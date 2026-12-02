mod scaffold;
use clap::{Parser, Subcommand};
use megumin_plugin_api::*;
use std::{
    net::{IpAddr, Ipv4Addr},
    path::PathBuf,
};
#[derive(Parser)]
#[command(name = "megumin", version, about = "MEGUMIN APK analysis workbench")]
struct Args {
    #[command(subcommand)]
    cmd: Command,
}
#[derive(Subcommand)]
enum Command {
    Serve {
        #[arg(long,default_value_t=IpAddr::V4(Ipv4Addr::LOCALHOST))]
        host: IpAddr,
        #[arg(long, default_value_t = 7331)]
        port: u16,
        #[arg(long)]
        apk: Option<PathBuf>,
        #[arg(long)]
        frontend_dir: Option<PathBuf>,
    },
    Explosion {
        path: PathBuf,
        #[arg(long)]
        json: bool,
        #[arg(long)]
        out: Option<PathBuf>,
    },
    Mcp {
        #[arg(long, required = true)]
        stdio: bool,
        #[arg(long)]
        apk: Option<PathBuf>,
    },
    Plugin {
        #[command(subcommand)]
        cmd: Plugins,
    },
    Tool {
        #[command(subcommand)]
        cmd: Tools,
    },
}
#[derive(Subcommand)]
enum Plugins {
    List,
    New {name:String,#[arg(long,value_enum)]kind:scaffold::Kind,#[arg(long,default_value=".")]out:PathBuf,#[arg(long)]sdk:Option<PathBuf>},
}
#[derive(Subcommand)]
enum Tools {
    Run {
        id: String,
        #[arg(long, default_value = "{}")]
        args: String,
        #[arg(long)]
        apk: Option<PathBuf>,
    },
}
#[tokio::main]
async fn main() -> Result<()> {
    let cmd = Args::parse().cmd;
    if let Command::Plugin{cmd:Plugins::New{name,kind,out,sdk}}=&cmd{
        let path=scaffold::create(name,*kind,out,sdk.as_deref())?;
        println!("{}",path.display());return Ok(())
    }
    let k = megumin_server::new_kernel()?;
    let apk = match &cmd {
        Command::Serve { apk, .. }
        | Command::Mcp { apk, .. }
        | Command::Tool {
            cmd: Tools::Run { apk, .. },
        } => apk.as_ref(),
        Command::Explosion { path, .. } => Some(path),
        _ => None,
    };
    if let Some(path) = apk {
        megumin_server::load_path(&k, path).await?;
    }
    match cmd {
        Command::Serve {
            host,
            port,
            frontend_dir,
            ..
        } => {
            let l = tokio::net::TcpListener::bind((host, port)).await?;
            eprintln!("MEGUMIN http://{}", l.local_addr()?);
            megumin_server::serve(k, l, frontend_dir).await?;
        }
        Command::Explosion { json, out, .. } => {
            let report = k.explosion(true).await?;
            let doc = serde_json::to_string_pretty(&report)?;
            if let Some(p) = out {
                tokio::fs::write(p, &doc).await?;
            }
            if json {
                println!("{doc}")
            } else {
                println!(
                    "{} · {}/100 ({})\n{}",
                    report.status, report.risk_score, report.risk_level, report.executive_summary
                );
            }
            ensure!(report.status == "completed", "analysis failed");
        }
        Command::Mcp { .. } => megumin_mcp::stdio(&k).await?,
        Command::Plugin { .. } => println!("{}", serde_json::to_string_pretty(&k.plugins())?),
        Command::Tool {
            cmd: Tools::Run { id, args, .. },
        } => {
            let r = k
                .invoke(ToolCallSource::Cli, &id, serde_json::from_str(&args)?)
                .await;
            println!("{}", serde_json::to_string_pretty(&r)?);
            ensure!(r.ok, "{}", r.summary);
        }
    }
    Ok(())
}
