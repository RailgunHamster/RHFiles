// Verify the packaged Windows launcher → runtime → isolated protocol DLL.
// Uses loopback and a disposable profile. No external credentials are needed.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, basename } from 'node:path';
import assert from 'node:assert/strict';

const exe = resolve(process.argv[2]);
const profile = await mkdtemp(join(tmpdir(), 'rhfiles-worker-'));
const calls = [];
const server = createServer((req, res) => {
  calls.push([req.method,req.url]);
  if(req.method === 'MKCOL') return res.writeHead(201).end();
  const xml = '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/a%20%26%20b/</d:href>' +
    '<d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop>' +
    '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';
  res.writeHead(207,{'content-type':'application/xml'}).end(xml);
});
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const config = {type:'webdav',url:'http://127.0.0.1:'+server.address().port+'/dav/',insecure:true};
  async function run(action,path) {
    const child = spawn(exe,['--rhfiles-network-worker-stdin'],{
      cwd:profile,windowsHide:true,timeout:25000,
      env:{...process.env,RHFILES_TEST_PROFILE_ROOT:profile,APPDATA:profile,
        LOCALAPPDATA:profile,RHFILES_TEST_DESKTOP_ID:'unavailable'},
    });
    let output='',errors='';
    child.stdout.setEncoding('utf8').on('data',x=>output+=x);
    child.stderr.setEncoding('utf8').on('data',x=>errors+=x);
    child.stdin.end(JSON.stringify({Protocol:{config,pin:'',password:'',action,args:{path}}}));
    const [exit] = await once(child,'close');
    assert.equal(exit,0,errors.slice(-250));
    const reply=JSON.parse(output.trim().split(/\r?\n/).at(-1)).Done;
    assert.ok(reply && 'Ok' in reply,JSON.stringify(reply));
    return reply.Ok;
  }
  const rows=await run('list','/');
  assert.equal(rows[0].name,'a & b');
  await run('mkdir','/batch');
  assert.deepEqual(calls,[['PROPFIND','/dav/'],['MKCOL','/dav/batch/']]);
  console.log(JSON.stringify({pass:true,calls}));
} finally {
  server.close();
  assert.equal(dirname(resolve(profile)),resolve(tmpdir()));
  assert.match(basename(profile),/^rhfiles-worker-[a-z0-9]+$/i);
  await rm(profile,{recursive:true,force:true});
}
