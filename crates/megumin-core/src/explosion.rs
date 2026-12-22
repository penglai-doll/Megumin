use super::*;
use tokio::task::JoinSet;
pub async fn execute(
    kernel: &MeguminKernel,
    ctx: &ToolContext,
    ai: bool,
    events: bool,
) -> Result<ExplosionReport> {
    let start = Instant::now();
    let started_at = now();
    let run = id("exp");
    let standalone=ctx.workspace()?.snapshot.read().standalone_dex();
    let mut stages = Vec::new();
    let mut jobs = Vec::new();
    let mut ids = BTreeSet::new();
    for plugin in &ctx.hooks {
        for spec in plugin.explosion_stages() {
            if standalone && !matches!(spec.id.as_str(), "stage.unseal" | "stage.dex_index") { continue; }
            if !ai && spec.id == "stage.ai_verdict" {
                continue;
            }
            ensure!(ids.insert(spec.id.clone()), "duplicate stage {}", spec.id);
            stages.push(ExplosionStageResult {
                id: spec.id.clone(),
                name: spec.name,
                chant: spec.chant,
                plugin_id: spec.plugin_id,
                depends_on: spec.depends_on,
                status: "pending".into(),
                ..Default::default()
            });
            jobs.push(plugin.clone());
        }
    }
    ensure!(!stages.is_empty(), "no enabled analysis stages");
    let workspace_id = ctx.workspace()?.snapshot.read().id.clone();
    let notify = |s: &[ExplosionStageResult]| {
        if events {
            let left = s
                .iter()
                .filter(|x| x.status == "pending" || x.status == "running")
                .count();
            emit(
                &kernel.events,
                "explosion.stage",
                json!({"workspaceId":workspace_id,"runId":run,"stages":s,"manaRemaining":100*left/s.len()}),
            );
        }
    };
    let mut complete = BTreeSet::new();
    let mut running = JoinSet::new();
    loop {
        for (i, s) in stages.iter_mut().enumerate() {
            if s.status == "pending" && s.depends_on.iter().all(|d| complete.contains(d)) {
                let job = jobs[i].clone();
                let ctx = ctx.clone();
                let stage = s.id.clone();
                s.status = "running".into();
                running.spawn_blocking(move || {
                    let t = Instant::now();
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        job.run_explosion_stage(&stage, &ctx)
                    }))
                    .unwrap_or_else(|_| Err(anyhow!("parser failed while processing {stage}")));
                    (i, t, result)
                });
            }
        }
        notify(&stages);
        let Some(next) = running.join_next().await else {
            break;
        };
        let (i, t, result) = next?;
        let s = &mut stages[i];
        s.duration_ms = t.elapsed().as_millis() as usize;
        match &result {
            Ok(msg) => {
                s.status = "completed".into();
                s.summary = msg.clone();
                complete.insert(s.id.clone());
            }
            Err(err) => {
                s.status = "failed".into();
                s.summary = format!("{err:#}");
            }
        }
        if events {
            kernel.record(
                ToolCallSource::ExplosionDag,
                &s.plugin_id,
                &s.id,
                json!({}),
                t,
                result.map(Value::String),
            );
        }
    }
    for s in &mut stages {
        if s.status == "pending" {
            s.status = "failed".into();
            s.summary = format!("unavailable dependencies: {}", s.depends_on.join(", "));
        }
    }
    notify(&stages);
    let dynamic_triage = if events && !standalone
        && ctx.settings.analysis.include_quick_dynamic
        && stages.iter().all(|s| s.status == "completed")
    {
        let deps = stages.iter().map(|s| s.id.clone()).collect();
        stages.push(ExplosionStageResult {
            id: "stage.dynamic_triage".into(),
            name: "快速动态采样".into(),
            chant: "观测运行轨迹".into(),
            plugin_id: "plugin.dynamic-instrumentation".into(),
            depends_on: deps,
            status: "running".into(),
            ..Default::default()
        });
        notify(&stages);
        let clock = Instant::now();
        let evidence = super::triage::collect(kernel, ctx).await;
        let stage = stages.last_mut().unwrap();
        stage.duration_ms = clock.elapsed().as_millis() as usize;
        stage.status = evidence["status"].as_str().unwrap_or("partial").into();
        stage.summary = evidence["summary"].as_str().unwrap_or_default().into();
        kernel.record(
            ToolCallSource::ExplosionDag,
            &stage.plugin_id,
            &stage.id,
            json!({}),
            clock,
            Ok(evidence.clone()),
        );
        notify(&stages);
        Some(evidence)
    } else {
        None
    };
    let snap = ctx.workspace()?.snapshot.read();
    let mut counts: BTreeMap<String, usize> = ["critical", "high", "medium", "low", "info"]
        .into_iter()
        .map(|k| (k.into(), 0))
        .collect();
    for f in &snap.findings {
        *counts.entry(f.severity.clone()).or_default() += 1;
    }
    let score =
        (counts["critical"] * 45 + counts["high"] * 20 + counts["medium"] * 8 + counts["low"] * 3)
            .min(100);
    let failure = stages
        .iter()
        .filter(|s| s.status == "failed")
        .map(|s| format!("{}: {}", s.id, s.summary))
        .collect::<Vec<_>>();
    let summary = if failure.is_empty() {
        stages
            .iter()
            .find(|s| s.id == "stage.ai_verdict")
            .map(|s| s.summary.clone())
            .unwrap_or_else(|| {
                format!(
                    "{} 含 {} 个类、{} 个原生库，检出 {} 条静态发现",
                    snap.summary.package_name,
                    snap.classes.len(),
                    snap.native_libs.len(),
                    snap.findings.len()
                )
            })
    } else {
        failure.join(" | ")
    };
    Ok(ExplosionReport {
        run_id: run,
        status: if failure.is_empty() {
            "completed"
        } else {
            "failed"
        }
        .into(),
        started_at,
        finished_at: Some(now()),
        total_duration_ms: start.elapsed().as_millis() as usize,
        risk_score: score,
        risk_level: match score {
            80.. => "critical",
            50.. => "high",
            15.. => "medium",
            _ => "low",
        }
        .into(),
        mana_remaining: 0,
        executive_summary: summary,
        stages,
        findings_count: counts,
        dynamic_triage,
    })
}
