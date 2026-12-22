use super::*;
use std::time::Duration;

// Only the emulator plugin can associate a serial with a live preset generation.
async fn verify(c: &ToolContext, device: &str, generation: &str) -> Result<Value> {
    let emulator = c.hooks.iter().find(|p| p.manifest().id == "plugin.emulator")
        .context("沙箱插件不可用，无法核验设备")?;
    let info = emulator.invoke_tool("emulator.sandbox_status",
        json!({"target":"preset","instanceId":generation,"inventory":true}),c).await?;
    ensure!(info["owned"] == true && info["instanceId"] == generation &&
        info["device"]["serial"] == device, "专属实例已切换，请重新检查");
    Ok(info)
}

fn failure(text:&str)->Option<&'static str> {
    let s=text.to_ascii_lowercase();
    if ["permission denied","access denied","not permitted","securityexception"].iter().any(|k|s.contains(k)){
        Some("denied")
    } else if ["not found","inaccessible","failed to","error:","unable to","invalid option"].iter().any(|k|s.contains(k)){
        Some("error")
    } else {None}
}

pub(super) fn logs(text:&str, summary_only:bool)->Value{
    if let Some(state)=failure(text.lines().next().unwrap_or("")) {
        return json!({"state":state,"text":"","count":null});
    }
    let entries:Vec<_>=text.lines().map(str::trim).filter(|l|!l.is_empty()&&!l.starts_with("---------")).collect();
    let related=entries.iter().filter(|l|l.contains("LSPosed")||l.contains("LSPManager")).count();
    let magisk=entries.iter().filter(|l|l.contains("Magisk")).count();
    let state=if entries.is_empty(){"empty"}else{"records"};
    json!({"state":state,"count":entries.len(),"magisk":magisk,"lsposed":related,
        "summaryOnly":summary_only,"text":if summary_only {String::new()}else{entries.join("\n")}})
}

fn marker(result:Result<String>)->String{
    match result {
        Ok(raw)=> match raw.trim(){
            "yes"=>"seen","no"=>"not_seen",_=>failure(&raw).unwrap_or("unknown")
        },
        Err(_)=>"error"
    }.to_string()
}

async fn read(adb:&AdbClient,device:&str,which:&str)->Result<Value>{
    match which {
        "frameworks.logs"=>Ok(logs(&adb.shell(device,"shell:logcat -d -t 120 -s LSPosed:I Magisk:I LSPManager:I").await?,true)),
        "frameworks.modules"=>{
            // An unreadable parent cannot prove a module directory is absent.
            let s=adb.shell(device,"shell:if ls -d /data/adb/modules 2>&1 >/dev/null; then if test -r /data/adb/modules && test -x /data/adb/modules; then echo visible; else echo denied; fi; fi").await?;
            let state=match s.trim(){"visible"=>"visible","denied"=>"denied",line if line.contains("No such file or directory")=>"absent",_=>failure(&s).unwrap_or("error")};
            Ok(json!({"state":state,"readable":state=="visible","listed":false,"modules":[],"note":"专属环境仅检查目录可见性，未枚举模块"}))
        }
        "frameworks.status"=>{
            let staged_cmd=format!("shell:{FRIDA_STAGED_QUERY}");
            let (staged,frida,magisk,daemon,lsposed,lspd)=tokio::join!(
                adb.shell(device,&staged_cmd),
                adb.shell(device,"shell:if pidof frida-server megumin-frida-server >/dev/null; then echo yes; else echo no; fi"),
                adb.shell(device,"shell:if command -v magisk >/dev/null; then echo yes; else echo no; fi"),
                adb.shell(device,"shell:if pidof magiskd >/dev/null; then echo yes; else echo no; fi"),
                adb.shell(device,"shell:if ls -d /data/adb/modules/zygisk_lsposed 2>&1 >/dev/null; then echo yes; fi"),
                adb.shell(device,"shell:if pidof lspd >/dev/null; then echo yes; else echo no; fi")
            );
            let staged=marker(staged);
            let lsposed=match lsposed {Ok(ref text) if text.contains("No such file or directory")=>"not_seen".to_string(), other=>marker(other)};
            Ok(json!({"checks":{
                "frida":{"visible":staged,"process":marker(frida)},
                "magisk":{"visible":marker(magisk),"process":marker(daemon)},
                "lsposed":{"visible":lsposed,"process":marker(lspd)}
            },"fridaBinaryStaged":match staged.as_str(){"seen"=>Some(true),"not_seen"=>Some(false),_=>None},
            "summaryOnly":true,"note":"仅核对普通调试权限可见的文件、命令和进程，不代表功能验证通过。"}))
        }
        _=>bail!("未知只读诊断"),
    }
}

pub(super) async fn inspect(c:&ToolContext,device:&str,id:&str,generation:&str)->Result<Value>{
    ensure!(!generation.is_empty(),"缺少专属实例");
    let before=verify(c,device,generation).await?;
    let mut output=tokio::time::timeout(Duration::from_secs(6),read(&AdbClient::default(),device,id))
        .await.context("只读诊断超时，请检查设备连接")??;
    verify(c,device,generation).await?;
    if id=="frameworks.status" {
        let hits = ["frida","magisk","lsposed"].iter()
            .filter(|name| output["checks"][**name]["process"]=="seen").count();
        output["message"]=json!(format!("已匹配 {hits} 个同名进程。请在「环境实测」查看各项权限和文件可见性。进程匹配不能证明功能可用。"));
    }
    output["instanceId"]=json!(generation);
    output["inventory"]=before["optionalComponents"].clone();
    Ok(output)
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn separates_headers_denial_and_records(){
        assert_eq!(logs("--------- beginning of main\n",true)["state"],"empty");
        assert_eq!(logs("Permission denied",true)["state"],"denied");
        assert_eq!(logs("error: device offline",true)["state"],"error");
        let records=logs("I Magisk: private\nI LSPosed: sample",true);
        assert_eq!(records["count"],2);
        assert_eq!(records["text"],"");
        assert_eq!(marker(Ok("no".into())),"not_seen");
        assert_eq!(marker(Ok("".into())),"unknown");
        assert_eq!(marker(Ok("permission denied".into())),"denied");
    }
}
