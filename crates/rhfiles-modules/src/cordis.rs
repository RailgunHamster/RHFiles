//! RHFiles service declarations and presentation of upstream runtime diagnostics.
use rh_cordis::{Binding, Client, Context, Manifest, Need, Offer, Plugin, Runtime, Version, VersionReq};
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
    marker::PhantomData,
    sync::{Arc, RwLock},
};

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
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub toggleable: bool,
}

pub struct Descriptor<'a> {
    pub id: &'a str,
    pub requires: &'a [&'a str],
    pub supported: bool,
    pub enabled: bool,
    pub toggleable: bool,
}

impl<'a> Descriptor<'a> {
    pub fn new(id: &'a str) -> Self {
        Self {
            id,
            requires: &[],
            supported: true,
            enabled: true,
            toggleable: false,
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

struct Inner {
    runtime: Runtime,
    disabled: BTreeSet<String>,
    toggleable: BTreeSet<String>,
    supported: HashMap<String, bool>,
    plugins: HashMap<String, Arc<dyn Plugin>>,
}

/// Bindings are cached by IPC slot. The upstream runtime owns the service
/// graph, activation, dependency resolution, diagnostics and call admission.
pub struct Services<S> {
    inner: RwLock<Inner>,
    client: Client,
    bindings: Vec<Binding>,
    ty: PhantomData<fn() -> S>,
}
impl<S> Default for Services<S> {
    fn default() -> Self {
        let runtime = Runtime::default();
        let client = runtime.client();
        Self {
            inner: RwLock::new(Inner {
                runtime,
                disabled: BTreeSet::new(),
                toggleable: BTreeSet::new(),
                supported: HashMap::new(),
                plugins: HashMap::new(),
            }),
            client,
            bindings: Vec::new(),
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
        let plugin: Arc<dyn Plugin> = Arc::new(Provider { manifest, create });
        {
            let mut inner = self.inner.write().expect("cordis services lock poisoned");
            inner.supported.insert(d.id.into(), d.supported);
            if d.toggleable {
                inner.toggleable.insert(d.id.into());
            }
            inner.plugins.insert(d.id.into(), plugin.clone());
            if d.supported && !d.enabled {
                plugin.manifest().validate()?;
                inner.disabled.insert(d.id.into());
            } else {
                inner.runtime.mount(plugin)?;
            }
        }
        let index = self.bindings.len();
        self.bindings
            .push(self.client.bind(d.id, VersionReq::STAR));
        Ok(index)
    }
    pub fn set_toggleable(&mut self, id: &str) {
        let mut inner = self.inner.write().expect("cordis services lock poisoned");
        if inner.plugins.contains_key(id) {
            inner.toggleable.insert(id.to_owned());
        }
    }
    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<PluginInfo, String> {
        let mut inner = self.inner.write().expect("cordis services lock poisoned");
        if !inner.plugins.contains_key(id) {
            return Err(format!("Unknown plugin: {id}"));
        }
        if !inner.toggleable.contains(id) {
            return Err(format!("Plugin cannot be toggled: {id}"));
        }
        if !inner.supported.get(id).copied().unwrap_or(false) {
            return Err(format!("Plugin is unsupported on this platform: {id}"));
        }
        if enabled {
            inner.disabled.remove(id);
            if inner.runtime.state(id).is_none() {
                let plugin = inner
                    .plugins
                    .get(id)
                    .cloned()
                    .ok_or_else(|| format!("Unknown plugin: {id}"))?;
                inner.runtime.mount(plugin)?;
            }
        } else {
            if inner.runtime.state(id).is_some() {
                inner.runtime.unmount(id)?;
            }
            inner.disabled.insert(id.to_owned());
        }
        Ok(Self::info_for_locked(&inner, "app", id))
    }
    pub fn is_active(&self, id: &str) -> bool {
        let inner = self.inner.read().expect("cordis services lock poisoned");
        matches!(inner.runtime.state(id), Some(rh_cordis::State::Active))
    }
    pub fn contains(&self, id: &str) -> bool {
        let inner = self.inner.read().expect("cordis services lock poisoned");
        inner.runtime.state(id).is_some() || inner.disabled.contains(id)
    }
    pub fn with_service<R>(&self, slot: usize, call: impl FnOnce(&S) -> R) -> Option<R> {
        self.bindings
            .get(slot)?
            .with(|provider| Ok(call(provider)))
            .ok()
    }
    pub fn with_named<R>(&self, id: &str, call: impl FnOnce(&S) -> R) -> Option<R> {
        self.client
            .bind(id, VersionReq::STAR)
            .with(|provider| Ok(call(provider)))
            .ok()
    }
    fn info_for_locked(inner: &Inner, scope: &str, id: &str) -> PluginInfo {
        use rh_cordis::State as Upstream;
        let toggleable = inner.toggleable.contains(id);
        if inner.disabled.contains(id) {
            return PluginInfo {
                scope: scope.into(),
                id: id.into(),
                state: State::Disabled,
                detail: vec![],
                toggleable,
            };
        }
        if let Some(d) = inner
            .runtime
            .diagnostics()
            .into_iter()
            .find(|d| d.manifest.id == id)
        {
            let (state, mut detail) = match d.state {
                Upstream::Active => (State::Active, vec![]),
                Upstream::Waiting(reason) => (State::Pending, vec![reason]),
                Upstream::Unsupported(_) => (State::Unsupported, vec![]),
                Upstream::Failed(error) => (State::Failed, vec![error]),
            };
            detail.extend(d.last_replacement_error);
            return PluginInfo {
                scope: scope.into(),
                id: d.manifest.id,
                state,
                detail,
                toggleable,
            };
        }
        PluginInfo {
            scope: scope.into(),
            id: id.into(),
            state: State::Unknown,
            detail: vec![],
            toggleable,
        }
    }
    pub fn snapshot(&self, scope: &str) -> Vec<PluginInfo> {
        use rh_cordis::State as Upstream;
        let inner = self.inner.read().expect("cordis services lock poisoned");
        let mut rows: Vec<_> = inner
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
                let toggleable = inner.toggleable.contains(&d.manifest.id);
                PluginInfo {
                    scope: scope.into(),
                    id: d.manifest.id,
                    state,
                    detail,
                    toggleable,
                }
            })
            .collect();
        rows.extend(inner.disabled.iter().map(|id| PluginInfo {
            scope: scope.into(),
            id: id.clone(),
            state: State::Disabled,
            detail: vec![],
            toggleable: inner.toggleable.contains(id),
        }));
        rows.sort_by(|a, b| a.id.cmp(&b.id));
        rows
    }
}
