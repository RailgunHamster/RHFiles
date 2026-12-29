import assert from 'node:assert/strict';

// Probe the rendered window. A full-height fade can erase the stroke while
// still passing a changed-pixel or presence check for the moving preview.
export function checkTabBorder(bmp, viewport, rect, bottom = false, accent = true) {
  const w=bmp.readInt32LE(18),h=bmp.readInt32LE(22),offset=bmp.readUInt32LE(10);
  assert.equal(bmp.readUInt16LE(28),32);
  const sx=w/viewport[0],sy=Math.abs(h)/viewport[1];
  const pixel=(x,y)=>{
    const i=offset+4*((h<0?y:h-1-y)*w+x);
    return [bmp[i+2],bmp[i+1],bmp[i]];
  };
  const dist=(a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])));
  const left=Math.ceil((rect.x+10)*sx),right=Math.floor((rect.x+rect.w-10)*sx);
  const ref=Math.round((rect.x+60)*sx);
  const y=Math.floor((rect.y+(bottom?rect.h-.5:.5))*sy);
  const color=pixel(ref,y);
  assert(right>ref && left>=0 && right<=w && y>=0 && y<Math.abs(h));
  if(accent)assert(color[2]-color[0]>65,'Missing blue border at '+y+' ('+color+')');
  else assert(dist(color,pixel(ref,y+Math.ceil(2*sy)))>3,'Missing inactive tab stroke');
  const gaps=[];
  for(let x=left;x<right;x++)if(dist(color,pixel(x,y))>3)gaps.push(x);
  assert.equal(gaps.length,0,'Interrupted border at x='+gaps[0]+', y='+y+', pixels='+gaps.length);
  return {y,pixels:right-left,color};
}
