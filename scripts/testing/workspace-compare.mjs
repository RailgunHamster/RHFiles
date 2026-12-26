// A local contact sheet of the renderer pairs. Use only generated QA captures.
import {existsSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {workspaceArtifacts as dir} from './workspace-protocol.mjs';

const pages={
  'emulator-home':'Android 模拟器首页','emulator-folder':'Android 模拟器文件夹',
  phone:'手机首页',folder:'手机文件夹',insets:'屏幕留白',landscape:'横屏',two:'上下分屏',
  'phone-settings':'手机设置',drawer:'抽屉',choices:'操作菜单',desktop:'桌面文件列表',preview:'桌面文件预览',
  columns:'分栏',grouped:'分组',preferences:'桌面设置',recycle:'回收站'
};
const items=[];
for(const [key,title] of Object.entries(pages)){
  const shot='fixture-'+key;
  const images=[
    ['原版',shot+'-reference.png'],
    ['修复前','before-parity/'+shot+'.png'],
    ['修复后',shot+'.png']
  ];
  const exists=([,file])=>existsSync(path.join(dir,file));
  if(!exists(images[0])||!exists(images[2]))continue;
  items.push({key,title,images:images.filter(exists)});
}
if(!items.length)throw Error('Capture paired frames with RHFILES_WORKSPACE_COMPARE=1 first');
const sections=items.map(({key,title,images})=>`<section id="${key}">
  ${images.map(([label,file])=>`<figure><figcaption>${title} · ${label}</figcaption>
    <a href="${file}"><img loading="lazy" src="${file}" alt="${title} · ${label}"></a></figure>`).join('\n')}
</section>`).join('\n');
const target=path.join(dir,'compare.html');
writeFileSync(target,`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>RHFiles 界面对照</title>
<style>
body{background:#e9edf5;color:#213151;font:14px system-ui;margin:0}
header{padding:14px;position:sticky;top:0;background:white;border-bottom:1px solid #d5deef}
a{color:#265ed3;text-decoration:none}header a{margin:6px;display:inline-block}
section{display:flex;align-items:flex-start;justify-content:center;gap:12px;padding:14px;scroll-margin-top:150px}
figure{margin:0;max-width:50%;min-width:0;flex:1}
figcaption{padding:8px 0;text-align:center;font-weight:bold}
img{border-radius:8px;width:100%;display:block}
section:target{background:#dce6fb}h1{margin:4px;font-size:16px}
@media(max-width:850px){header{position:static}section{scroll-margin:0;overflow:auto;justify-content:flex-start}figure{flex:none;min-width:85vw}}
</style><header><h1>RHFiles 界面对照 · 点击图片查看原图</h1>
${items.map(({key,title})=>`<a href="#${key}">${title}</a>`).join('')}</header>
<main>${sections}</main></html>`);
console.log('Captured '+items.length+' pairs in '+target);
