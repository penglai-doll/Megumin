use super::*;
use rusqlite::{Connection, OpenFlags, limits::Limit, types::ValueRef};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncWriteExt},
};

const MAX_BYTES: u64 = 64 << 20;

pub(super) fn read_pragma(sql: &str) -> bool {
    let Some(rest) = sql.strip_prefix("pragma ") else {
        return false;
    };
    let rest = rest.trim();
    if let Some((op, arg)) = rest.split_once('(') {
        matches!(
            op.trim(),
            "table_info" | "table_xinfo" | "index_info" | "index_list" | "foreign_key_list"
        ) && arg.strip_suffix(')').map(str::trim).is_some_and(identifier)
    } else {
        matches!(
            rest,
            "user_version"
                | "schema_version"
                | "page_size"
                | "page_count"
                | "application_id"
                | "table_list"
                | "database_list"
        )
    }
}

// Compare DB and WAL hashes before and after transfer. The SHM index may change as readers join.
async fn inventory_with_mode(
    adb: &AdbClient,
    s: &DynamicSessionInfo,
    name: &str,
) -> Result<Vec<(String, u64, String)>> {
    let dir_prefix = "databases";
    let script = format!(
        r#"cd {dir_prefix} || exit 1
for f in {name} {name}-wal {name}-shm {name}-journal; do
    if test -f "$f"; then
        size=$(stat -c %s "$f") || exit 1
        test "$size" -le {MAX_BYTES} || exit 1
        case "$f" in {name}-shm) hash=shm;; *) hash=$(sha256sum "$f") || exit 1;; esac
        set -- $hash
        echo "$f $size $1"
    fi
done
echo DONE"#
    );
    let out = adb
        .shell(
            &s.device_id,
            &format!("shell:run-as {} sh -c '{script}'", s.package_name),
        )
        .await?;
    ensure!(
        !out.contains("not debuggable") && !out.trim_start().starts_with("run-as:"),
        "Android 未授权数据库读取。请改用自有调试版本或导入应用导出的 SQLite 文件"
    );
    ensure!(
        out.lines().last() == Some("DONE"),
        "无法读取应用数据库，请确认数据库存在、大小不超过 64 MiB 且具备读取权限"
    );
    parse_inventory(&out, name)
}

fn parse_inventory(out: &str, name: &str) -> Result<Vec<(String, u64, String)>> {
    let mut files = Vec::new();
    let mut total = 0u64;
    for line in out.lines().take_while(|s| *s != "DONE") {
        let row: Vec<_> = line.split_whitespace().collect();
        ensure!(row.len() == 3, "数据库文件信息无效");
        let file = row[0];
        let suffix = file.strip_prefix(name).context("数据库文件名不匹配")?;
        let size = row[1].parse::<u64>()?;
        // Android TRUNCATE mode leaves an empty journal after a successful commit.
        if suffix == "-journal" && size == 0 {
            continue;
        }
        ensure!(
            matches!(suffix, "" | "-wal" | "-shm"),
            "数据库存在活动回滚日志，请在写入结束后重试"
        );
        total = total.checked_add(size).context("文件长度无效")?;
        ensure!(total <= MAX_BYTES, "数据库和日志总量超过 64 MiB");
        ensure!(
            suffix == "-shm" && row[2] == "shm"
                || row[2].len() == 64 && row[2].bytes().all(|b| b.is_ascii_hexdigit()),
            "无法核对数据库摘要"
        );
        files.push((file.to_owned(), size, row[2].into()));
    }
    ensure!(
        files
            .first()
            .is_some_and(|(f, n, _)| f == name && *n >= 100),
        "数据库不存在或文件头不完整"
    );
    Ok(files)
}

pub(super) async fn query_copy(
    adb: &AdbClient,
    s: &DynamicSessionInfo,
    name: &str,
    query: String,
) -> Result<Value> {
    copy_result(adb, s, name, query, false).await
}

pub(super) async fn copy_result(
    adb: &AdbClient,
    s: &DynamicSessionInfo,
    name: &str,
    query: String,
    schema: bool,
) -> Result<Value> {
    let dir = tempfile::tempdir()?;
    let files = inventory_with_mode(adb, s, name).await?;
    for (file, size, expected_hash) in &files {
        use sha2::{Digest, Sha256};
        let exec_cmd = format!("exec:run-as {} cat databases/{file}", s.package_name);
        let mut stream = adb
            .service(Some(&s.device_id), &exec_cmd)
            .await?
            .take(*size + 1);
        let suffix = file.strip_prefix(name).context("数据库文件名不匹配")?;
        // SHM contains volatile locks and a derived index. Preserve its bytes separately and
        // let SQLite build a fresh local WAL index from the verified DB and WAL.
        let local = if suffix == "-shm" {
            "source-shm".into()
        } else {
            format!("data.db{suffix}")
        };
        let mut dst = File::create(dir.path().join(local)).await?;
        tokio::time::timeout(Duration::from_secs(30), async {
            let mut hash = Sha256::new();
            let mut buf = vec![0; 64 * 1024];
            let mut length = 0;
            loop {
                let count = stream.read(&mut buf).await?;
                if count == 0 {
                    break;
                }
                length += count as u64;
                dst.write_all(&buf[..count]).await?;
                hash.update(&buf[..count]);
            }
            dst.flush().await?;
            ensure!(
                length == *size
                    && (expected_hash == "shm"
                        || format!("{:x}", hash.finalize()) == *expected_hash),
                "数据库在复制期间发生变化，请稍后重试"
            );
            Ok::<_, anyhow::Error>(())
        })
        .await
        .context("复制数据库超时")??;
    }
    ensure!(
        inventory_with_mode(adb, s, name).await? == files,
        "数据库在复制期间发生变化，请稍后重试"
    );
    tokio::task::spawn_blocking(move || read_result(&dir.path().join("data.db"), &query, schema))
        .await?
}

pub(super) fn import(encoded: &str, query: &str) -> Result<Value> {
    use base64::Engine;
    ensure!(
        encoded.len() <= 1398104,
        "本地导入支持 1 MiB 以内的单文件数据库"
    );
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .context("导入内容无效")?;
    ensure!(
        bytes.len() <= 1 << 20 && bytes.starts_with(b"SQLite format 3\0"),
        "无法识别 SQLite 文件，请选择未加密的完整导出"
    );
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("export.db");
    std::fs::write(&path, bytes)?;
    read_result(&path, query, true)
}

#[cfg(test)]
fn read(path: &Path, query: &str) -> Result<Value> {
    read_result(path, query, false)
}

fn read_result(path: &Path, query: &str, schema: bool) -> Result<Value> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")?;
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, 1024 * 1024)?;
    db.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0)?;
    let start = Instant::now();
    db.progress_handler(
        1000,
        Some(move || start.elapsed() >= Duration::from_secs(3)),
    );
    let mut stmt = db
        .prepare(query)
        .context("无法准备 SQLite 查询，请检查表名与字段")?;
    ensure!(stmt.readonly(), "仅支持只读 SQLite 查询");
    let cols: Vec<_> = stmt.column_names().into_iter().map(str::to_owned).collect();
    let mut iter = stmt.query([])?;
    let mut out = Vec::new();
    let mut bytes = 0;
    while let Some(row) = iter.next().context("读取 SQLite 行失败或查询超时")? {
        let mut obj = serde_json::Map::new();
        for (i, col) in cols.iter().enumerate() {
            let v = match row.get_ref(i)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) => json!(n),
                ValueRef::Real(n) => json!(n),
                ValueRef::Text(b) => json!(String::from_utf8_lossy(b)),
                ValueRef::Blob(b) => {
                    use std::fmt::Write;
                    let mut text = String::with_capacity(b.len() * 2);
                    for byte in b {
                        write!(text, "{byte:02x}")?;
                    }
                    json!({"hex":text})
                }
            };
            bytes += col.len() + v.to_string().len();
            ensure!(bytes <= 4 << 20, "查询结果超过 4 MiB，请选择较少字段");
            obj.insert(col.clone(), v);
        }
        out.push(Value::Object(obj));
        ensure!(out.len() <= 2000, "结果行数过多");
    }
    if schema {
        let more = out.len() == 101 && query.contains("LIMIT 101 OFFSET");
        if more {
            out.pop();
        }
        return Ok(json!({"columns":cols,"rows":out,"hasMore":more}));
    }
    Ok(Value::Array(out))
}

#[test]
fn query_wal_snapshot_and_read_only_metadata() -> Result<()> {
    let source = tempfile::tempdir()?;
    let db = Connection::open(source.path().join("data.db"))?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(k INTEGER, v TEXT); INSERT INTO t VALUES(7,'中文');")?;
    let copy = tempfile::tempdir()?;
    for file in ["data.db", "data.db-wal", "data.db-shm"] {
        std::fs::copy(source.path().join(file), copy.path().join(file))?;
    }
    let path = copy.path().join("data.db");
    assert_eq!(read(&path, "SELECT * FROM t")?, json!([{"k":7,"v":"中文"}]));
    assert_eq!(read(&path, "PRAGMA table_info(t)")?[0]["name"], "k");
    assert!(read(&path, "DELETE FROM t").is_err());
    assert!(read_pragma("pragma table_info(t)"));
    assert!(!read_pragma("pragma writable_schema=on"));
    assert!(!read_pragma("pragma table_info(t); drop table t;"));
    Ok(())
}

#[tokio::test]
async fn absent_android_sqlite_uses_verified_wal_copy_through_monitor() -> Result<()> {
    use sha2::{Digest, Sha256};
    use tokio::net::{TcpListener, TcpStream};
    async fn request(s: &mut TcpStream) -> Result<String> {
        let mut prefix = [0; 4];
        s.read_exact(&mut prefix).await?;
        let len = usize::from_str_radix(std::str::from_utf8(&prefix)?, 16)?;
        let mut bytes = vec![0; len];
        s.read_exact(&mut bytes).await?;
        Ok(String::from_utf8(bytes)?)
    }
    let source = tempfile::tempdir()?;
    let db = Connection::open(source.path().join("t.db"))?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE words(name); INSERT INTO words VALUES('本机查询');")?;
    let mut inventory = String::new();
    let mut files = Vec::new();
    for name in ["t.db", "t.db-wal", "t.db-shm"] {
        let bytes = std::fs::read(source.path().join(name))?;
        let checksum = if name.ends_with("-shm") {
            "shm".into()
        } else {
            format!("{:x}", Sha256::digest(&bytes))
        };
        inventory.push_str(&format!("{name} {} {checksum}\n", bytes.len()));
        files.push((name, bytes));
    }
    inventory.push_str("DONE\n");
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let mut engine = HybridDynamicEngine::default();
    engine.adb.address = listener.local_addr()?;
    let mut snap = WorkspaceSnapshot::default();
    snap.summary.package_name = "app.test".into();
    let (events, _) = tokio::sync::broadcast::channel(16);
    let ctx = ToolContext {
        settings: Default::default(),
        active: Some(Arc::new(WorkspaceState::new(Arc::from([]), snap))),
        events,
        cancel: CancellationToken::new(),
        hooks: vec![],
        extensions: Default::default(),
    };
    let info = DynamicSessionInfo {
        session_id: "sid".into(),
        device_id: "test-device".into(),
        package_name: "app.test".into(),
        pid: 42,
        ..Default::default()
    };
    engine.sessions.lock().insert(
        "sid".into(),
        Session {
            info,
            cancel: CancellationToken::new(),
            frida_cancel: None,
            preferences: Default::default(),
        },
    );
    let peer = tokio::spawn(async move {
        for i in 0..8 {
            let (mut sock, _) = listener.accept().await?;
            assert_eq!(request(&mut sock).await?, "host:transport:test-device");
            sock.write_all(b"OKAY").await?;
            let cmd = request(&mut sock).await?;
            sock.write_all(b"OKAY").await?;
            let data = match i {
                0 => {
                    assert_eq!(cmd, "shell:ps -A");
                    b"USER PID NAME\nu0_a12 42 app.test\n".as_slice()
                }
                1 => {
                    assert_eq!(cmd, "track-jdwp");
                    b"000242"
                }
                2 => {
                    assert_eq!(cmd, "shell:command -v sqlite3");
                    b""
                }
                3 | 7 => {
                    assert!(cmd.starts_with("shell:run-as app.test sh -c 'cd databases"));
                    inventory.as_bytes()
                }
                _ => {
                    let (name, contents) = &files[i - 4];
                    assert_eq!(cmd, format!("exec:run-as app.test cat databases/{name}"));
                    contents.as_slice()
                }
            };
            sock.write_all(data).await?;
        }
        Ok::<_, anyhow::Error>(())
    });
    let monitor = Monitor {
        engine: Arc::new(engine),
        inspector: false,
    };
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        monitor.invoke_tool(
            "sysmon.query_sqlite",
            json!({"sessionId":"sid","name":"t.db","sql":"SELECT name FROM words"}),
            &ctx,
        ),
    )
    .await??;
    assert_eq!(result, json!([{"name":"本机查询"}]));
    peer.await??;
    Ok(())
}

#[test]
fn truncate_journal_and_active_writer() -> Result<()> {
    let digest = "0".repeat(64);
    let inventory = |size| format!("lab.db 20480 {digest}\nlab.db-journal {size} {digest}\nDONE");
    assert_eq!(parse_inventory(&inventory(0), "lab.db")?.len(), 1);
    assert!(
        parse_inventory(&inventory(512), "lab.db")
            .unwrap_err()
            .to_string()
            .contains("回滚日志")
    );
    Ok(())
}

#[test]
fn explicit_export_reads_columns_pages_and_rejects_writes() -> Result<()> {
    use base64::Engine;
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("demo.db");
    let db = Connection::open(&path)?;
    db.execute_batch("CREATE TABLE [我的 笔记](id INTEGER, name TEXT); CREATE TABLE pending(t TEXT); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<105) INSERT INTO [我的 笔记] SELECT i,'中文' FROM n;")?;
    drop(db);
    let bytes = base64::engine::general_purpose::STANDARD.encode(std::fs::read(path)?);
    let select = |name: &str, n| {
        import(
            &bytes,
            &sql_query(&json!({"databaseBase64":bytes,"table":name,"page":n}))?,
        )
    };
    let first = select("我的 笔记", 0)?;
    assert_eq!(first["rows"].as_array().unwrap().len(), 100);
    assert_eq!(first["hasMore"], true);
    assert_eq!(select("我的 笔记", 1)?["rows"][4]["id"], 105);
    assert_eq!(select("pending", 0)?["columns"], json!(["t"]));
    assert!(sql_query(&json!({"sql":"DELETE FROM pending"})).is_err());
    assert!(import(&bytes, "DELETE FROM pending").is_err());
    assert!(import("SGVsbG8=", "SELECT 1").is_err());
    Ok(())
}
