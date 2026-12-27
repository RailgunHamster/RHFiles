// PDF.js uses these methods in both the window and the module worker.
// Install only missing features, before the first PDF.js module evaluates.
const method=(target,name,value)=>{
  if(typeof target[name]!=='function')Object.defineProperty(target,name,{configurable:true,writable:true,value});
};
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
