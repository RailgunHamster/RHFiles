//! Isolated, deterministic scene and actual Cordis factory/GPU acceptance.
//! cargo build -p rhfiles-ui-{desktop,mobile,files,panels} first.
use rhfiles_ui_host::*;
use rhfiles_ui_kit::*;
use serde_json::{json, Value};
use std::path::PathBuf;
fn cmd(id: &str, name: &str, icon: &str) -> Command {
    Command::new(id, name, icon)
}
fn sample(phone: bool, home: bool) -> Model {
    let toolbar = [
        ("new", "新建"),
        ("cut", "剪切"),
        ("copy", "复制"),
        ("paste", "粘贴"),
        ("rename", "重命名"),
        ("delete", "删除"),
        ("sort", "排序"),
        ("hidden", "隐藏项目"),
        ("group", "分组"),
    ]
    .map(|(icon, text)| Command {
        selected: icon == "hidden",
        ..cmd(icon, text, icon)
    })
    .to_vec();
    let tools = [
        "details",
        "thumbnails",
        "cards",
        "columns",
        "chart",
        "image",
        "preview",
        "dual",
        "theme",
        "refresh",
        "settings",
        "nearby",
    ]
    .map(|icon| Command {
        id: format!("layout:{icon}"),
        icon: icon.into(),
        selected: matches!(icon, "details" | "preview"),
        ..Default::default()
    })
    .to_vec();
    let sidebar = [
        ("", "目录树"),
        ("folder", "Workspace"),
        ("folder", "RHFiles"),
        ("folder", "Design"),
        ("", "RHFiles 设备"),
        ("devices", "Winserver"),
        ("devices", "Server-Home"),
        ("device", "管理设备组"),
        ("", "收藏夹"),
        ("starFill", "RHFiles"),
        ("", "快速访问"),
        ("desktop", "桌面"),
        ("download", "下载"),
        ("file", "文档"),
        ("image", "图片"),
        ("music", "音乐"),
        ("video", "视频"),
        ("trash", "回收站"),
        ("", "此电脑"),
        ("drive", "Windows (C:)"),
    ]
    .iter()
    .enumerate()
    .map(|(j, (icon, title))| Command {
        group: icon.is_empty(),
        selected: j == 2,
        color: if *icon == "starFill" {
            "gold".into()
        } else {
            String::new()
        },
        ..cmd(&format!("side:{j}"), title, icon)
    })
    .collect();
    let commands = [
        ("new", "新建"),
        ("cards", "视图"),
        ("sort", "排序"),
        ("refresh", "刷新"),
    ]
    .map(|(icon, title)| cmd(icon, title, icon))
    .to_vec();
    let cards = [
        ("storage", "内部存储", "#5572d8", "hero", "98 GB / 256 GB"),
        ("download", "下载", "#b78a41", "category", "Download"),
        ("image", "图片", "#9662b7", "category", "文件类型"),
        ("audio", "音频", "#27877f", "category", ""),
        ("video", "视频", "#c36268", "category", ""),
        ("document", "文档", "#528bc1", "category", ""),
        ("archive", "压缩包", "#b08451", "category", ""),
        ("apk", "安装包", "#27877f", "category", ""),
        ("recent", "最近修改", "#63879a", "category", ""),
        ("star", "收藏夹", "#ca9940", "category", ""),
        ("server", "从电脑访问", "#54877b", "", "局域网传输"),
        ("chart", "空间分析", "#8b739a", "", "查看文件占用"),
        ("settings", "设置", "#748193", "", "显示与权限"),
        ("network", "网络位置", "#5a87b4", "", "SMB / WebDAV"),
        ("cloud", "云盘", "#957abc", "", "文件提供者"),
        ("apps", "应用管理", "#318574", "", "启动、卸载"),
        ("clipboard", "文件任务", "#b78a41", "", "进度"),
        ("trash", "回收站", "#c36268", "", "恢复本机文件"),
        ("nearby", "附近互传", "#9662b7", "", "同一网络"),
    ]
    .map(|(icon, title, color, variant, sub)| Command {
        aux: variant.into(),
        sub: sub.into(),
        color: color.into(),
        progress: (variant == "hero").then_some(0.38),
        ..cmd(icon, title, icon)
    })
    .to_vec();
    let pane = Pane {
        title: if home { "RHFiles" } else { "内部存储" }.into(),
        epoch: "sample".into(),
        path: "D:/Workspace/RHFiles".into(),
        home,
        layout: "details".into(),
        count: if home { 0 } else { 18 },
        status: if home { "" } else { "18 个项目" }.into(),
        sort: "name".into(),
        crumbs: if phone {
            vec![cmd("a", "内部存储", "")]
        } else {
            vec![
                cmd("a", "D", ""),
                cmd("b", "Workspace", ""),
                cmd("c", "RHFiles", ""),
            ]
        },
        tabs: vec![
            Command {
                selected: true,
                aux: "close:0:1".into(),
                ..cmd("tab:0:1", "D:/Workspace/RHFiles", "")
            },
            Command {
                aux: "close:0:2".into(),
                ..cmd("tab:0:2", "D:/Design", "")
            },
        ],
        commands,
        cards,
        ..Default::default()
    };
    let labels = [
        ("name", "名称"),
        ("type", "类型"),
        ("size", "大小"),
        ("modified", "修改日期"),
        ("created", "创建日期"),
        ("preview", "预览"),
    ]
    .into_iter()
    .map(|(k, v)| (k.into(), v.into()))
    .collect();
    let preview = (!phone).then(|| Panel {
        title: "settings.json".into(),
        items: [
            "JSON",
            "{",
            "  \"language\": \"zh-CN\",",
            "  \"theme\": \"system\",",
            "  \"preview\": true",
            "}",
        ]
        .map(|s| Command {
            title: s.into(),
            color: "accent".into(),
            ..Default::default()
        })
        .to_vec(),
        ..Default::default()
    });
    Model {
        phone,
        toolbar,
        tools,
        sidebar,
        panes: vec![pane],
        search_hint: "在 RHFiles 中搜索".into(),
        labels,
        preview,
        preview_width: 326.,
        favorite: true,
        ..Default::default()
    }
}
fn packet(phone: bool, home: bool) -> Value {
    let model = sample(phone, home);
    let names = [
        "assets",
        "docs",
        "examples",
        "src",
        "tests",
        "旅行日志.md",
        "宣传手册.pdf",
        "build.ps1",
        "Cargo.toml",
        "LICENSE",
        "README.md",
        "settings.json",
        "version.txt",
        "icons",
        "resources",
        "views",
        "报告.zip",
        "设计草图.jpg",
    ];
    let rows:Vec<_>=names.iter().enumerate().map(|(index,name)|{
        let folder=index<5;let kind=if folder{"文件夹"}else{match index{5|10=>"Markdown",6=>"PDF 文档",11=>"JSON",_=>"文件"}};
        let icon=match index{5|10=>"md",6=>"pdf",8|11=>"code",16=>"archive",17=>"image",_=>"file"};
        json!({"index":index,"name":name,"icon":icon,"kind":kind,"folder":folder,"selected":index==11,
            "modified":"2026年10月18日 12:30","created":"2026年09月01日 10:00","size":if folder{""}else{"28 KB"},"detail":format!("{kind} · 2026-10-18")})
    }).collect();
    json!({"schema":1,"session":"qa","sequence":1,"width":if phone{412}else{1440},"height":if phone{896}else{820},"scale":1.,"model":model,"inspect":true,
        "pages":if home{json!([])}else{json!([{"pane":0,"epoch":"sample","start":0,"items":rows}])}})
}
fn main() -> Result<(), String> {
    let dir = std::env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or("test-artifacts/workspace".into());
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut gpu = Gpu::offscreen()?;
    let mut painter = Painter::default();
    println!("GPU {}", gpu.backend);
    for name in [
        "desktop", "dark", "mobile", "home", "tiles", "split", "menu",
    ] {
        let phone = matches!(name, "mobile" | "home");
        let mut data = packet(phone, name == "home");
        if name == "dark" {
            data["model"]["dark"] = json!(true);
        }
        if name == "tiles" {
            data["model"]["panes"][0]["layout"] = json!("thumbnails");
        }
        if name == "split" {
            data["model"]["preview"] = Value::Null;
            let second = data["model"]["panes"][0].clone();
            data["model"]["panes"].as_array_mut().unwrap().push(second);
            let mut second = data["pages"][0].clone();
            second["pane"] = json!(1);
            data["pages"].as_array_mut().unwrap().push(second);
        }
        if name == "menu" {
            data["model"]["overlay"] =
                json!({"kind":"menu","x":644,"y":287,"items":data["model"]["toolbar"]});
        }
        let mut engine = Engine::default();
        let out = engine.update(serde_json::from_value(data).unwrap())?;
        let list = out.hits.as_ref().unwrap();
        assert!(list.len() > 6);
        let scale = if phone { 2. } else { 1. };
        let jobs = painter.paint(&engine, scale, gpu.limit, &mut vec![]);
        let frame = gpu.capture(jobs)?;
        assert!(frame.pixels().any(|x| x[2] > x[0].saturating_add(30)));
        frame
            .save(dir.join(format!("{name}.png")))
            .map_err(|e| e.to_string())?;
        println!(
            "{name}: {} actions, {} primitives",
            list.len(),
            engine.scene.draw.len()
        );
    }
    Ok(())
}
