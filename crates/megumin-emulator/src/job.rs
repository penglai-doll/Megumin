//! Keep the Windows launcher and its QEMU descendants in one owned process tree.
use megumin_plugin_api::*;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};

pub(super) fn create() -> Result<OwnedHandle> {
    // No security attributes or name: the handle is private and non-inheritable.
    let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if raw.is_null() {
        return Err(std::io::Error::last_os_error().into());
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = Default::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // Windows copies the initialized limits before this call returns.
    let ok = unsafe {
        SetInformationJobObject(
            handle.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(handle)
}
pub(super) fn assign(job: &OwnedHandle, child: &tokio::process::Child) -> Result<()> {
    let process = child.raw_handle().context("模拟器进程已退出")?;
    // Both borrowed handles remain open for this call.
    if unsafe { AssignProcessToJobObject(job.as_raw_handle(), process) } == 0 {
        return Err(std::io::Error::last_os_error()).context("无法跟踪专属模拟器的子进程");
    }
    Ok(())
}

// A suspended launcher cannot create QEMU before it joins the job.
pub(super) fn start(
    cmd: &mut tokio::process::Command,
    job: &OwnedHandle,
) -> Result<tokio::process::Child> {
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First,
                Thread32Next,
            },
            Threading::{
                CREATE_NO_WINDOW, CREATE_SUSPENDED, OpenThread, ResumeThread, THREAD_SUSPEND_RESUME,
            },
        },
    };
    let child = cmd
        .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
        .kill_on_drop(true)
        .spawn()?;
    assign(job, &child)?;
    let pid = child.id().context("缺少模拟器进程 ID")?;
    // The primary thread handle from CreateProcess is not exposed by std or Tokio.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(std::io::Error::last_os_error().into());
    }
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let mut entry = THREADENTRY32 {
        dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
        ..Default::default()
    };
    let mut found = unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) };
    while found != 0 {
        if entry.th32OwnerProcessID == pid {
            let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
            if thread.is_null() {
                return Err(std::io::Error::last_os_error().into());
            }
            let thread = unsafe { OwnedHandle::from_raw_handle(thread) };
            if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
                return Err(std::io::Error::last_os_error().into());
            }
            return Ok(child);
        }
        found = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) };
    }
    bail!("无法恢复专属模拟器的启动线程")
}

#[tokio::test]
async fn closes_the_descendant_after_its_launcher_exits() -> Result<()> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;
    use windows_sys::Win32::{
        Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
    };
    let job = create()?;
    let script = r#"$null=[Console]::ReadLine()
$info=[Diagnostics.ProcessStartInfo]::new('powershell.exe','-NoProfile -Command Start-Sleep 15')
$info.UseShellExecute=$false
$info.CreateNoWindow=$true
$info.RedirectStandardInput=$true
$info.RedirectStandardOutput=$true
$info.RedirectStandardError=$true
[Console]::WriteLine([Diagnostics.Process]::Start($info).Id)"#;
    let mut launcher = tokio::process::Command::new("powershell.exe");
    launcher
        .args(["-NoProfile", "-NoLogo", "-Command", script])
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    let mut child = start(&mut launcher, &job)?;
    child
        .stdin
        .take()
        .context("test stdin")?
        .write_all(b"\n")
        .await?;
    let out = child.wait_with_output().await?;
    let pid = std::str::from_utf8(&out.stdout)?.trim().parse::<u32>()?;
    // Observe the specific descendant without taking ownership of its process.
    let raw = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    ensure!(!raw.is_null(), "missing test descendant");
    let descendant = unsafe { OwnedHandle::from_raw_handle(raw) };
    assert_eq!(
        unsafe { WaitForSingleObject(descendant.as_raw_handle(), 0) },
        WAIT_TIMEOUT
    );
    drop(job);
    assert_eq!(
        unsafe { WaitForSingleObject(descendant.as_raw_handle(), 5000) },
        WAIT_OBJECT_0
    );
    Ok(())
}
