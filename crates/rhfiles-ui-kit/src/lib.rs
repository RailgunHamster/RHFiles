//! Versioned, allocator-independent interface between the workspace and its Cordis
//! providers. Only visible rows, display strings and opaque action IDs cross it.
//! A provider never receives OS handles, credentials or a file operation capability.
#[doc(hidden)]
pub use rhfiles_module_abi as abi;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub mod scene;
pub mod selection;
pub mod virtual_list;
pub use scene::*;

pub const SCHEMA: u16 = 1;
pub const LAYOUT: &str = "workspace.layout.v1";
pub const MAX_WINDOW: usize = 4096;

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Command {
    pub id: String,
    pub title: String,
    pub sub: String,
    pub icon: String,
    pub color: String,
    pub selected: bool,
    pub disabled: bool,
    pub group: bool,
    pub indent: u8,
    pub aux: String,
    pub progress: Option<f32>,
}
impl Command {
    pub fn new(id: impl Into<String>, title: impl Into<String>, icon: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            icon: icon.into(),
            ..Default::default()
        }
    }
}
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Row {
    pub index: usize,
    pub name: String,
    pub kind: String,
    pub icon: String,
    pub detail: String,
    pub size: String,
    pub modified: String,
    pub created: String,
    pub badge: String,
    pub thumb: String,
    pub color: String,
    pub folder: bool,
    pub hidden: bool,
    pub cut: bool,
    pub group: bool,
    pub selected: bool,
}
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Group {
    pub start: usize,
    pub title: String,
}
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Column {
    pub id: String,
    pub title: String,
    pub count: usize,
    pub offset: f32,
    pub error: String,
    pub rows: Vec<Row>,
    pub reveal: Option<usize>,
}
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Pane {
    /// Changes on navigation or reorder. An action from a superseded listing is discarded.
    pub epoch: String,
    pub title: String,
    pub path: String,
    pub layout: String,
    pub home: bool,
    pub busy: bool,
    pub status: String,
    pub empty: String,
    pub count: usize,
    pub selected: usize,
    /// Bounded preview of (icon, display name, disambiguating parent).
    pub drag_items: Vec<(String, String, String)>,
    pub focus: Option<usize>,
    pub anchor: Option<usize>,
    pub sort: String,
    pub desc: bool,
    pub crumbs: Vec<Command>,
    pub tabs: Vec<Command>,
    pub commands: Vec<Command>,
    pub groups: Vec<Group>,
    pub columns: Vec<Column>,
    pub earlier: bool,
    pub later: bool,
    pub transfer: Vec<Command>,
    pub cards: Vec<Command>,
    pub tool: Option<Panel>,
    pub drawer: Vec<Command>,
    pub paste: String,
    pub paste_target: String,
    pub paste_disabled: bool,
    pub address: bool,
    pub swiped: Option<usize>,
    pub row_height: f32,
    pub tile_size: f32,
    pub viewport: Option<Bounds>,
    pub reset_scroll: Option<f32>,
    pub reveal: Option<usize>,
}
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Panel {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub item_rects: Vec<Bounds>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub menu_rects: Vec<Bounds>,
    pub title: String,
    pub subtitle: String,
    pub kind: String,
    pub items: Vec<Command>,
    pub x: f32,
    pub y: f32,
    pub image: String,
}
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Model {
    /// Logical rectangles occupied by live WebView controls below the GPU window.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub web_regions: Vec<Bounds>,
    pub phone: bool,
    pub dark: bool,
    pub language: String,
    pub active: usize,
    pub rows: bool,
    pub ratio: f32,
    pub sidebar_width: f32,
    pub preview_width: f32,
    pub panes: Vec<Pane>,
    pub toolbar: Vec<Command>,
    pub tools: Vec<Command>,
    pub sidebar: Vec<Command>,
    pub labels: BTreeMap<String, String>,
    pub palette: BTreeMap<String, String>,
    pub search: String,
    pub search_hint: String,
    pub favorite: bool,
    pub notice: String,
    pub overlay: Option<Panel>,
    pub preview: Option<Panel>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentation: Option<Presentation>,
}
impl Model {
    pub fn label<'a>(&'a self, s: &'a str) -> &'a str {
        self.labels.get(s).map(String::as_str).unwrap_or(s)
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.web_regions.len() > 16
            || self.web_regions.iter().any(|b| !b.valid())
            || self.overlay.as_ref().is_some_and(|p| {
                p.item_rects.len() > 512
                    || p.menu_rects.len() > 16
                    || p.item_rects.iter().chain(&p.menu_rects).any(|b| !b.valid())
            })
        {
            return Err("Invalid web control geometry".into());
        }
        if let Some(layer) = &self.presentation {
            layer.validate()?;
            if self.overlay.is_some() {
                return Err("Document already owns the overlay".into());
            }
        }
        if !(1..=2).contains(&self.panes.len()) || self.active >= self.panes.len() {
            return Err("Invalid pane identity".into());
        }
        for p in &self.panes {
            if p.columns.len() > 8
                || p.columns.iter().any(|c| {
                    c.id.is_empty()
                        || c.id.len() > 60
                        || c.count > 100_000_000
                        || c.rows.len() > MAX_WINDOW
                        || c.rows.iter().any(|x| x.index >= c.count)
                })
            {
                return Err("Invalid column window".into());
            }
            if p.drag_items.len() > 10
                || p.groups.len() > 20_000
                || p.groups.iter().any(|group| group.start >= p.count)
                || p.groups
                    .windows(2)
                    .any(|pair| pair[0].start >= pair[1].start)
            {
                return Err("Invalid group boundaries".into());
            }
            if p.epoch.is_empty()
                || p.epoch.len() > 256
                || p.count > 100_000_000
                || p.selected > p.count
                || p.tabs.len() > 2000
                || p.cards.len() > 4096
                || p.crumbs.len() > 512
            {
                return Err("Invalid workspace pane".into());
            }
        }
        if self.sidebar.len() > 20_000 || self.toolbar.len() + self.tools.len() > 512 {
            return Err("Workspace limits exceeded".into());
        }
        Ok(())
    }
}
/// Slot is filled by a different Cordis provider. Geometry uses logical points.
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
pub struct Slot {
    pub kind: String,
    pub pane: usize,
    pub rect: Bounds,
}
#[derive(Default, Debug, Serialize, Deserialize)]
pub struct Request {
    pub schema: u16,
    pub slot: Slot,
    pub offset: f32,
    pub drawer: f32,
    pub model: Model,
    pub items: Vec<Row>,
}
impl Request {
    pub fn pane(&self) -> &Pane {
        &self.model.panes[self.slot.pane]
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.schema != SCHEMA
            || self.slot.pane >= self.model.panes.len()
            || !self.slot.rect.valid()
            || self.items.len() > MAX_WINDOW
        {
            return Err("Unsupported workspace request".into());
        }
        self.model.validate()
    }
}
pub fn dispatch(
    op: &str,
    data: &[u8],
    layout: fn(&Request) -> Scene,
) -> Result<Option<Vec<u8>>, String> {
    if op != LAYOUT {
        return Ok(None);
    }
    if data.len() > 32 * 1024 * 1024 {
        return Err("Workspace request exceeds 32 MiB".into());
    }
    let request: Request = serde_json::from_slice(data).map_err(|e| e.to_string())?;
    request.validate()?;
    let mut scene = layout(&request);
    scene.schema = SCHEMA;
    scene.validate()?;
    serde_json::to_vec(&scene)
        .map(Some)
        .map_err(|e| e.to_string())
}
#[macro_export]
macro_rules! plugin {
    ($id:literal,$layout:path) => {
        unsafe extern "C" fn invoke(
            _: *const std::ffi::c_void,
            request: *const $crate::abi::RequestV1,
        ) -> i32 {
            $crate::abi::serve_json(request, |op, bytes| $crate::dispatch(op, bytes, $layout))
        }
        /// # Safety
        /// The Cordis loader supplies capacity bytes of aligned, writable storage.
        #[no_mangle]
        pub unsafe extern "C" fn rhfiles_plugin_factory_v1(
            out: *mut $crate::abi::ServiceV1,
            capacity: usize,
        ) -> i32 {
            $crate::abi::export(out, capacity, $id.as_bytes(), invoke)
        }
    };
}
