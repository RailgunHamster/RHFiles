//! RHFiles service declarations and presentation of upstream runtime diagnostics.
use rh_cordis::{Binding, Context, Manifest, Need, Offer, Plugin, Runtime, Version, VersionReq};
use serde::Serialize;
use std::{collections::BTreeSet, marker::PhantomData, sync::Arc};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Active,
    Disabled,
    Pending,
    Unsupported,
    Failed,
    Unknown,
}

#[derive(Clone, Debug, Serialize)]
pub struct PluginInfo {
    pub scope: String,
    pub id: String,
    pub state: State,
    pub detail: Vec<String>,
}

pub struct Descriptor<'a> {
    pub id: &'a str,
    pub requires: &'a [&'a str],
    pub supported: bool,
    pub enabled: bool,
}

impl<'a> Descriptor<'a> {
    pub fn new(id: &'a str) -> Self {
        Self {
            id,
            requires: &[],
            supported: true,
            enabled: true,
        }
    }
}

/// RHFiles IPC and C factories both expose a version-one service.
struct Provider<F> {
    manifest: Manifest,
    create: F,
}
impl<S: Send + Sync + 'static, F: Fn() -> Result<S, String> + Send + Sync + 'static> Plugin
    for Provider<F>
{
    fn manifest(&self) -> &Manifest {
        &self.manifest
    }
    fn activate(&self, ctx: &mut Context<'_>) -> Result<(), String> {
        for need in &self.manifest.requires {
            ctx.dependency(&need.id)?.with::<S, _>(|_| Ok(()))?;
        }
        ctx.provide(&self.manifest.id, (self.create)()?)
    }
}

/// Bindings are cached by IPC slot. The upstream runtime owns the service
/// graph, activation, dependency resolution, diagnostics and call admission.
pub struct Services<S> {
    runtime: Runtime,
    bindings: Vec<Binding>,
    disabled: BTreeSet<String>,
    ty: PhantomData<fn() -> S>,
}
impl<S> Default for Services<S> {
    fn default() -> Self {
        Self {
            runtime: Runtime::default(),
            bindings: Vec::new(),
            disabled: BTreeSet::new(),
            ty: PhantomData,
        }
    }
}
impl<S: Send + Sync + 'static> Services<S> {
    pub fn register(&mut self, d: Descriptor<'_>, service: S) -> Result<usize, String>
    where
        S: Clone,
    {
        self.register_with(d, move || Ok(service.clone()))
    }
    pub fn register_with(
        &mut self,
        d: Descriptor<'_>,
        create: impl Fn() -> Result<S, String> + Send + Sync + 'static,
    ) -> Result<usize, String> {
        if self.contains(d.id) {
            return Err(format!("Duplicate plugin: {}", d.id));
        }
        let version = Version::new(1, 0, 0);
        let mut manifest = Manifest::new(d.id, version.clone());
        manifest.provides.push(Offer {
            id: d.id.to_owned(),
            version,
            multi: false,
        });
        manifest.requires = d
            .requires
            .iter()
            .map(|id| Need {
                id: (*id).to_owned(),
                version: VersionReq::STAR,
                optional: false,
            })
            .collect();
        if !d.supported {
            manifest
                .capabilities
                .insert("unavailable-on-this-platform".into());
        }
        if d.supported && !d.enabled {
            manifest.validate()?;
            self.disabled.insert(d.id.into());
        } else {
            self.runtime
                .mount(Arc::new(Provider { manifest, create }))?;
        }
        let index = self.bindings.len();
        self.bindings
            .push(self.runtime.client().bind(d.id, VersionReq::STAR));
        Ok(index)
    }
    pub fn contains(&self, id: &str) -> bool {
        self.runtime.state(id).is_some() || self.disabled.contains(id)
    }
    pub fn with_service<R>(&self, slot: usize, call: impl FnOnce(&S) -> R) -> Option<R> {
        self.bindings
            .get(slot)?
            .with(|provider| Ok(call(provider)))
            .ok()
    }
    pub fn with_named<R>(&self, id: &str, call: impl FnOnce(&S) -> R) -> Option<R> {
        self.runtime
            .client()
            .bind(id, VersionReq::STAR)
            .with(|provider| Ok(call(provider)))
            .ok()
    }
    pub fn snapshot(&self, scope: &str) -> Vec<PluginInfo> {
        use rh_cordis::State as Upstream;
        let mut rows: Vec<_> = self
            .runtime
            .diagnostics()
            .into_iter()
            .map(|d| {
                let (state, mut detail) = match d.state {
                    Upstream::Active => (State::Active, vec![]),
                    Upstream::Waiting(reason) => (State::Pending, vec![reason]),
                    Upstream::Unsupported(_) => (State::Unsupported, vec![]),
                    Upstream::Failed(error) => (State::Failed, vec![error]),
                };
                detail.extend(d.last_replacement_error);
                PluginInfo {
                    scope: scope.into(),
                    id: d.manifest.id,
                    state,
                    detail,
                }
            })
            .collect();
        rows.extend(self.disabled.iter().map(|id| PluginInfo {
            scope: scope.into(),
            id: id.clone(),
            state: State::Disabled,
            detail: vec![],
        }));
        rows.sort_by(|a, b| a.id.cmp(&b.id));
        rows
    }
}
