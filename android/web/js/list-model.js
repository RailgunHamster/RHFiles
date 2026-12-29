/* Shared, testable list geometry, album grouping and bounded thumbnail work. */
(function(root,factory){const value=factory();if(typeof module==='object'&&module.exports)module.exports=value;else root.mobileList=value;})(globalThis,()=>{
  function range(scroll,viewport,height,columns,count){return {first:Math.max(0,Math.floor(scroll/height)-3)*columns,last:Math.min(count,(Math.ceil((scroll+viewport)/height)+3)*columns)};}
  function directoryFor(route){return route?.screen==='folder'?route.path:route?.screen==='library'?route.folder:null;}
  function categoryFiles(entries,category){return entries.filter(e=>!e.isDir&&(category==='recent'||e.kind===category||category==='document'&&e.kind==='code'));}
  function capturePosition(entries,scroll,viewport,height,columns,exclude=[]){
    const ignored=new Set(exclude),first=Math.floor(scroll/height)*columns,visibleEnd=Math.ceil((scroll+viewport)/height)*columns,anchors=[];
    function add(i){const entry=entries[i];if(!entry||ignored.has(entry.path))return;const top=i>=first&&i<visibleEnd?Math.floor(i/columns)*height-scroll:-(scroll%height);anchors.push({path:entry.path,top});}
    for(let i=first;i<entries.length&&anchors.length<16;i++)add(i);
    for(let i=Math.min(first-1,entries.length-1);i>=0&&anchors.length<16;i--)add(i);
    return {scroll,anchors};
  }
  function restorePosition(entries,position,height,columns){
    const indexes=new Map(entries.map((e,i)=>[e.path,i]));
    for(const a of position?.anchors||[]){const i=indexes.get(a.path);if(i!==undefined)return Math.max(0,Math.floor(i/columns)*height-a.top);}
    return Math.max(0,position?.scroll||0);
  }
  function albums(entries,parentOf,baseName){
    const groups=new Map();
    for(const entry of entries){if(entry.isDir)continue;const path=entry.parentPath||parentOf(entry.path);let album=groups.get(path);
      if(!album){album={path,name:baseName(path)||path,isDir:true,kind:'folder',libraryAlbum:true,count:0,size:0,modifiedMs:0,cover:entry};groups.set(path,album);}
      album.count++;album.size+=entry.size||0;if((entry.modifiedMs||0)>(album.cover.modifiedMs||0)||((entry.modifiedMs||0)===(album.cover.modifiedMs||0)&&entry.path<album.cover.path))album.cover=entry;album.modifiedMs=Math.max(album.modifiedMs,entry.modifiedMs||0);
    }return [...groups.values()];
  }
  function reconcile(container,entries,build,key=e=>e.path){
    const old=new Map([...container.children].map(node=>[node.dataset.path,node]));
    const keep=new Set(entries.map(key));for(const [path,node] of old)if(!keep.has(path))node.remove();
    entries.forEach((entry,index)=>{const node=old.get(key(entry))||build(entry);if(container.children[index]!==node)container.insertBefore(node,container.children[index]||null);});
  }
  function thumbnailLoader(read,{limit=2,capacity=256,now=Date.now}={}){
    const cache=new Map(),pending=new Map();let active=0,generation=0;const queue=[];
    function remember(key,value){cache.delete(key);cache.set(key,{value,at:now()});while(cache.size>capacity)cache.delete(cache.keys().next().value);}
    function pump(){while(active<limit&&queue.length){const job=queue.shift();job.targets=job.targets.filter(t=>t.alive());if(!job.targets.length){pending.delete(job.key);continue;}active++;
      Promise.resolve().then(()=>read(job.entry)).then(result=>{if(job.generation!==generation)return;const value=typeof result==='string'?result:result?.dataUrl;remember(job.key,value||'');for(const target of job.targets)if(target.alive()&&value)target.apply(value);},()=>{if(job.generation===generation)remember(job.key,'');}).finally(()=>{for(const target of job.targets)target.done?.();if(pending.get(job.key)===job)pending.delete(job.key);active--;pump();});
    }}
    const keyOf=entry=>JSON.stringify([entry.path,entry.modifiedMs,entry.size,entry.revision,entry.coverShowHidden,entry.coverEpoch]);
    function request(entry,apply,alive,done){const key=keyOf(entry);const hit=cache.get(key);
      if(hit&&(hit.value||now()-hit.at<60000)){cache.delete(key);cache.set(key,hit);if(hit.value)apply(hit.value);done?.();return;}
      const target={apply,alive,done};const existing=pending.get(key);if(existing){existing.targets.push(target);return;}
      const job={key,entry,targets:[target],generation};pending.set(key,job);queue.push(job);queueMicrotask(pump);
    }
    function prune(){for(let i=queue.length-1;i>=0;i--){queue[i].targets=queue[i].targets.filter(t=>t.alive());if(!queue[i].targets.length){pending.delete(queue[i].key);queue.splice(i,1);}}}
    function clear(keepLocalRoot=''){
      generation++;
      // A connection refresh may revoke a remote credential. Preserve only
      // completed, positive entries from the mounted internal volume.
      if(!keepLocalRoot.startsWith('/'))cache.clear();
      else for(const [key,hit] of cache){
        if(!hit.value||!JSON.parse(key)[0]?.startsWith(keepLocalRoot+'/'))cache.delete(key);
      }
      for(const [key,job] of pending){
        if(keepLocalRoot.startsWith('/')&&job.entry.path?.startsWith(keepLocalRoot+'/')){
          job.generation=generation;continue;
        }
        pending.delete(key);
        for(const target of job.targets)target.done?.();
      }
      for(let i=queue.length-1;i>=0;i--)if(queue[i].generation!==generation)queue.splice(i,1);
    }
    // A positive cache entry owns the corresponding native texture ID.
    // Eviction, permission changes and content changes invalidate both.
    const textureKey=entry=>cache.get(keyOf(entry))?.texture;
    function stage(entry,key){
      const hit=cache.get(keyOf(entry));
      if(!hit?.value||hit.texture||hit.value.length>100000)return;
      // Native submissions acknowledge only after workspace_frame succeeds.
      return {key,data:hit.value,area:1,record:{set submitted(ok){if(ok)hit.texture=key;}}};
    }
    function load(entry,alive,texture){
      return new Promise(resolve=>{
        const finish=()=>resolve('');
        request(entry,value=>{
          const hit=cache.get(keyOf(entry));
          if(texture&&hit?.value===value)hit.texture=texture;
          resolve(value);
        },()=>{if(alive())return true;finish();return false;},finish);
      });
    }
    const peek=entry=>cache.get(keyOf(entry))?.value||'';
    return {request,prune,clear,load,textureKey,peek,stage};
  }
  function layout(width,height,hinge){
    let left=0,top=0,right=width,bottom=height,rail=width>=840?232:0;
    if(hinge?.separating){const b=hinge.bounds;
      if(hinge.orientation==='vertical'&&b.left>=180&&width-b.right>=320){rail=Math.floor(b.left);left=Math.ceil(b.right);}
      else if(hinge.orientation==='horizontal'){if(b.top>=height-b.bottom&&b.top>=240)bottom=Math.floor(b.top);else if(height-b.bottom>=240)top=Math.ceil(b.bottom);rail=width>=840?232:0;}
    }
    return {left:Math.max(left,rail),top,width:Math.max(1,right-Math.max(left,rail)),height:Math.max(1,bottom-top),rail,railWidth:rail?Math.min(280,rail):0};
  }
  // Android WebView may treat custom schemes as opaque and expose an empty
  // URL.hostname. This is our private UUID namespace, not a general web URL.
  function remoteId(path){
    if(typeof path!=='string'||/[?#]/.test(path))return null;
    return /^remote:\/\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?:\/|$)/i.exec(path)?.[1].toLowerCase()||null;
  }
  function sharedDriveLetters(rootEntries){
    if(!Array.isArray(rootEntries))return [];
    const seen=new Set(),out=[];
    for(const e of rootEntries){
      if(!e||!e.isDir)continue;
      const m=/^([A-Za-z]):?$/.exec(String(e.name||'').trim());
      if(m){const d=m[1].toUpperCase();if(!seen.has(d)){seen.add(d);out.push(d);}}
    }
    return out;
  }
  function resolveWindowsDrivePath(input,rootPath,rootEntries){
    let text=String(input||'').trim();
    if((text.startsWith('"')&&text.endsWith('"'))||(text.startsWith("'")&&text.endsWith("'")))text=text.slice(1,-1).trim();
    const rhMatch=/^rh:\/\/[^/\\?#]+[/\\]+(.*)$/i.exec(text);
    if(rhMatch)text=rhMatch[1].trim();
    if((text.startsWith('"')&&text.endsWith('"'))||(text.startsWith("'")&&text.endsWith("'")))text=text.slice(1,-1).trim();
    const match=/^([A-Za-z]):?(?:[\\/](.*))?$/.exec(text);
    if(!match)throw Error('请输入盘符开头的电脑路径，如 C:\\Users\\40608\\Documents');
    const drive=match[1].toUpperCase();
    const rawTail=(match[2]||'').replace(/\\/g,'/').replace(/\/+$/,'');
    if(rawTail.includes('//'))throw Error('电脑路径包含空目录段');
    const segments=rawTail?rawTail.split('/'):[];
    for(const seg of segments){
      if(!seg||seg==='.'||seg==='..'||seg.length>240||/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(seg)||/[. ]$/.test(seg))throw Error('电脑路径包含无效文件名：'+seg);
    }
    const shares=Array.isArray(rootEntries)?rootEntries:[];
    const driveEntry=shares.find(e=>e&&e.isDir&&/^[A-Za-z]:?$/.test(String(e.name||''))&&String(e.name).replace(/:$/,'').toUpperCase()===drive);
    if(!driveEntry){
      const available=sharedDriveLetters(shares);
      throw Error('该设备未共享 '+drive+' 盘'+(available.length?'（当前已共享 '+available.map(d=>d+':').join('、')+'）':'（仅当电脑共享了 '+drive+' 盘而非普通文件夹时可用）'));
    }
    const baseRoot=String(rootPath||'').replace(/\/+$/,'')+'/';
    const sharePath=(driveEntry.path||(baseRoot+encodeURIComponent(driveEntry.name))).replace(/\/+$/,'');
    const chain=[{path:sharePath,parentPath:baseRoot,label:drive+':'}];
    let current=sharePath;
    for(const seg of segments){
      const next=current+'/'+encodeURIComponent(seg);
      chain.push({path:next,parentPath:current,label:seg});
      current=next;
    }
    const target=chain.at(-1);
    return {drive,shareName:driveEntry.name,segments,path:target.path,parentPath:target.parentPath,label:target.label,chain};
  }
  return {range,directoryFor,categoryFiles,capturePosition,restorePosition,albums,reconcile,thumbnailLoader,layout,remoteId,sharedDriveLetters,resolveWindowsDrivePath};
});
