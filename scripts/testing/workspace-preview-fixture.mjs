// Synthetic source bytes only, with the real native Cordis presentation channel.
export async function providePreviewFiles(page,dir,files){
  await page.addInitScript(({dir,data})=>{
    const sources=new Map(),entries=[];
    for(const [name,encoded,type]of data){
      const bytes=Uint8Array.from(atob(encoded),ch=>ch.charCodeAt(0));
      const path=dir+'\\'+name;
      entries.push({name,path,is_dir:false,kind:name.split('.').at(-1),extension:name.split('.').at(-1),size:bytes.length});
      sources.set(path,URL.createObjectURL(new Blob([bytes],{type})));
    }
    window.uploads=new Set();
    window.__TAURI_INTERNALS__={convertFileSrc:path=>sources.get(path)||'',invoke:async(cmd,p={})=>{
      if(cmd==='workspace_frame'){
        if(p.frame.model)window.previewDraw=p.frame.model.presentation?.draw;
        for(const image of p.frame.images)if(image.data)window.uploads.add(image.key);
      }
      if(cmd.startsWith('workspace_'))return window.workspaceTestInvoke(cmd,p);
      if(cmd==='get_known_folders')return {home:dir,downloads:dir,desktop:dir,documents:dir};
      if(cmd==='get_env'||cmd==='parent_path')return dir;
      if(cmd==='get_window_label')return 'main';
      if(cmd==='get_instance_profile')return {desktopIdentified:true};
      if(cmd==='list_dir')return {entries};
      if(cmd==='scan_media_tree')return {items:entries.map((f,i)=>({...f,kind:f.extension==='png'?'image':'video',width:320,height:180,folder:dir,folderName:'Documents',relDir:'',modifiedTs:10+i}))};
      if(cmd==='get_media_waterfall_thumb')return {thumbPath:entries.find(f=>f.extension==='png')?.path};
      if(cmd==='list_dir_batch')return window.__TAURI_INTERNALS__.invoke(cmd,p);
      if(cmd==='list_user_themes')return {themes:[],errors:[]};
      if(cmd==='list_i18n_files')return ['zh-CN.json','en.json'];
      if(cmd==='device_groups')return {groups:[],devices:[],enabled:false};
      if(cmd==='network_location')return {profiles:[]};
      if(cmd==='component_status')return {plugins:[],status:'idle',available:[]};
      if(['get_drives','recover_interrupted_operations','network_discover','get_tags','plugin_catalog','load_pinned','db_load_recent','list_mtp_devices'].includes(cmd))return [];
      return null;
    }};
  },{dir,data:files.map(([name,buffer,type])=>[name,buffer.toString('base64'),type])});
}
