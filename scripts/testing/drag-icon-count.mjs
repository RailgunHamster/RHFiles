import assert from 'node:assert/strict';

// Count connected patches in the actual native frame, independently of the
// selection and the layout engine. A number or one stack cannot pass for ten.
export function folderComponents(bmp, viewport, rect) {
  assert.equal(bmp.readUInt16LE(28),32);
  const w=bmp.readInt32LE(18),h=bmp.readInt32LE(22),offset=bmp.readUInt32LE(10);
  const sx=w/viewport[0],sy=Math.abs(h)/viewport[1];
  const left=Math.ceil(rect.x*sx),top=Math.ceil(rect.y*sy);
  const width=Math.floor(rect.w*sx),height=Math.floor(rect.h*sy);
  assert(left>=0&&top>=0&&left+width<=w&&top+height<=Math.abs(h));
  const stride=width+2,mask=new Uint8Array(stride*(height+2));
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const row=h<0?top+y:h-1-top-y;
    const i=offset+4*(row*w+left+x),b=bmp[i],g=bmp[i+1],r=bmp[i+2];
    if(r>=190&&g>=128&&r-b>68&&g-b>32)mask[(y+1)*stride+1+x]=1;
  }
  const found=[];
  for(let i=0;i<mask.length;i++){
    if(!mask[i])continue;
    const stack=[i];
    mask[i]=0;
    let pixels=0,x=0,y=0;
    while(stack.length){
      const j=stack.pop();
      x+=j%stride;y+=Math.floor(j/stride);pixels++;
      for(const k of [j+1,j-1,j-stride,j+stride]){
        if(mask[k]){mask[k]=0;stack.push(k)}
      }
    }
    if(pixels>=5)found.push({x:x/pixels/sx,y:y/pixels/sy,pixels});
  }
  return found;
}
