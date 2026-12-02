/* Directory module wire v1. The WebView reads row views into the IPC buffer. */
globalThis.RHFilesDirectory = (() => {
  const text = new TextDecoder('utf-8', {fatal:true});
  function decode(payload, android = false) {
    const bytes = ArrayBuffer.isView(payload)
      ? new Uint8Array(payload.buffer,payload.byteOffset,payload.byteLength) : new Uint8Array(payload);
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u32 = i => data.getUint32(i, true);
    if (bytes.length < 24 || u32(0) !== 0x42444852 || u32(4) !== 1 || u32(12) !== 64)
      throw Error('Unsupported directory batch');
    const count = u32(8), start = 24 + u32(16);
    let cursor = start + count * 64;
    if (cursor + u32(20) !== bytes.length) throw Error('Invalid directory batch length');
    const metadata = android ? JSON.parse(text.decode(bytes.subarray(24, start))) : null;
    const entries = new Array(count);
    for (let i=0, row=start; i<count; i++, row+=64) {
      const flags=u32(row), mode=u32(row+4);
      const size=Number(data.getBigUint64(row+8,true)), modified=data.getBigInt64(row+16,true);
      const strings=[];
      for (let column=0; column<6; column++) {
        const end=cursor+u32(row+40+4*column);
        if (end>bytes.length) throw Error('Invalid directory string');
        strings.push(text.decode(bytes.subarray(cursor,end)));
        cursor=end;
      }
      const [name,path,kind,sizeDisplay,modifiedLabel,createdLabel]=strings;
      if (android) {
        entries[i]={name,path,isDir:!!(flags&1),hidden:!!(flags&2),isSymlink:!!(flags&16),size,kind,
          modifiedMs:modified===-(1n<<63n)?null:Number(modified),mode:mode===0xffffffff?null:mode};
      } else {
        const folderSize=data.getBigUint64(row+32,true);
        entries[i]={name,path,extension:kind,size,is_dir:!!(flags&1),is_hidden:!!(flags&2),
          is_system:!!(flags&4),is_dot:!!(flags&8),size_display:sizeDisplay,
          modified:modifiedLabel,created:createdLabel,modified_ts:Number(modified),
          created_ts:Number(data.getBigInt64(row+24,true)),folder_size:folderSize===(1n<<64n)-1n?null:Number(folderSize)};
      }
    }
    if (cursor!==bytes.length) throw Error('Invalid directory string table');
    return android ? {...metadata,entries} : entries;
  }
  return {decode};
})();
