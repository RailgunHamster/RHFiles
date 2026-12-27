// Only enumerate paths returned by the selected device share. Thumbnail and
// media requests are separate and made on demand for the visible tiles.
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./device-paths.js'));
  else root.RHFilesDeviceWaterfall=factory(root.RHFilesDevicePaths);
})(globalThis,P=>{
  'use strict';
  const images=new Set('png jpg jpeg webp gif bmp avif tif tiff ico svg heic'.split(' '));
  const videos=new Set('mp4 mkv mov avi webm m4v wmv flv mpeg mpg ts mts m2ts 3gp ogv'.split(' '));
  async function scan(root,{list,active,showHiddenAttr,showDotfiles,showSystem,maxItems=20000,maxDirs=256}){
    const start=P.parse(root);
    if(!start.parts.length)throw Error('[invalid_path] Select a shared folder');
    const queue=[{path:start.uri,relDir:''}],seen=new Set([start.uri]),items=[];
    let truncated=false,at=0,skipped=0;
    const deadline=performance.now()+20000;
    function check(){if(!active())throw Error('SCAN_CANCELLED');}
    async function read(dir){
      try{
        const result=await list(dir.path);
        const entries=Array.isArray(result)?result:result?.entries;
        if(!Array.isArray(entries))throw Error('[invalid_response] Expected entries');
        return entries;
      }catch(error){
        check();
        if(dir.path===start.uri||!/\[(forbidden|not_found|access_denied)\]/i.test(String(error)))throw error;
        skipped++;
        truncated=true;
        return [];
      }
    }
    while(at<queue.length){
      check();
      if(performance.now()>deadline){truncated=true;break;}
      const batch=queue.slice(at,at+3);
      at+=batch.length;
      const results=await Promise.all(batch.map(read));
      check();
      for(const [i,entries]of results.entries()){
        const parent=batch[i];
        for(const file of entries){
          const name=file?.name;
          if(typeof name!=='string'||file.is_recycle_entry||file.recycle_id||
            (!showDotfiles&&(file.is_dot||name.startsWith('.')))||
            (!showHiddenAttr&&file.is_hidden)||(!showSystem&&file.is_system))continue;
          let path;
          try{
            path=P.join(parent.path,name);
            if(P.parse(file.path).uri!==path)continue;
          }catch{continue;}
          if(seen.has(path))continue;
          if(file.is_dir){
            if(file.remote_mutation_revision)continue;
            if(queue.length>=maxDirs){truncated=true;continue;}
            seen.add(path);
            queue.push({path,relDir:parent.relDir?parent.relDir+'/'+name:name});
            continue;
          }
          const extension=name.includes('.')?name.split('.').pop().toLowerCase():'';
          const kind=images.has(extension)?'image':videos.has(extension)?'video':'';
          if(!kind)continue;
          if(items.length>=maxItems)return {items,truncated:true,skipped};
          seen.add(path);
          items.push({path,name,kind,extension,relDir:parent.relDir,width:0,height:0,
            size:file.size||0,modifiedTs:file.modified_ts||0,createdTs:file.created_ts||0});
        }
      }
    }
    return {items,truncated,skipped};
  }
  return Object.freeze({scan});
});