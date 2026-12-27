// PDF.js uses these methods in both the window and the module worker.
// Install only missing features, before the first PDF.js module evaluates.
const method=(target,name,value)=>{
  if(typeof target[name]!=='function')Object.defineProperty(target,name,{configurable:true,writable:true,value});
};
// Some Android WebViews can parse the page and its text, but lack the
// transfer used by the PDF worker to finish font data. PDF.js then skips
// the rest of the page's drawing operators and reports a successful draw.
method(ArrayBuffer.prototype,'transferToFixedLength',function(newLength){
  const size=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'byteLength').get.call(this);
  const requested=newLength===undefined?size:+newLength;
  const length=Number.isNaN(requested)?0:Math.trunc(requested);
  if(!Number.isSafeInteger(length)||length<0)throw new RangeError('Invalid ArrayBuffer length');
  const source=new Uint8Array(this); // Reject a detached buffer before allocating.
  if(length===size&&!this.resizable&&typeof structuredClone==='function'){
    return structuredClone(this,{transfer:[this]});
  }
  const result=new ArrayBuffer(length);
  new Uint8Array(result).set(source.subarray(0,Math.min(size,length)));
  if(typeof structuredClone==='function')structuredClone(null,{transfer:[this]});
  else{
    const {port1,port2}=new MessageChannel();
    try{port1.postMessage(null,[this]);}finally{port1.close();port2.close();}
  }
  return result;
});
method(Promise,'withResolvers',function(){
  let resolve,reject;
  const promise=new this((accept,decline)=>{resolve=accept;reject=decline;});
  return {promise,resolve,reject};
});
method(Promise,'try',function(callback,...args){
  return new this(resolve=>resolve(callback(...args)));
});
method(AbortSignal,'any',function(signals){
  const controller=new AbortController(),sources=new Set(signals);
  for(const source of sources){
    if(source.aborted){controller.abort(source.reason);return controller.signal;}
  }
  const forward=event=>{
    for(const source of sources)source.removeEventListener('abort',forward);
    controller.abort(event.target.reason);
    sources.clear();
  };
  for(const source of sources)source.addEventListener('abort',forward,{once:true});
  return controller.signal;
});
