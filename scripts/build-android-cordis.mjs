import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const [target, output, ndk] = process.argv.slice(2);
const targets = {
  aarch64: ['aarch64-linux-android', 'aarch64-linux-android', 'arm64-v8a'],
  armv7: ['armv7-linux-androideabi', 'armv7a-linux-androideabi', 'armeabi-v7a'],
  x86_64: ['x86_64-linux-android', 'x86_64-linux-android', 'x86_64'],
  i686: ['i686-linux-android', 'i686-linux-android', 'x86'],
};
if (!Object.hasOwn(targets, target) || !output || !ndk) {
  throw new Error('Expected Android target, JNI output directory and NDK directory');
}
const [triple, clangTarget, abi] = targets[target];
const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const tools = join(ndk, 'toolchains/llvm/prebuilt', os + '-x86_64/bin');
const compiler = join(tools, clangTarget + '24-clang' + (os === 'windows' ? '.cmd' : ''));
if (!existsSync(compiler)) throw new Error('Missing NDK compiler: ' + compiler);
const key = triple.replaceAll('-', '_');
const dest = resolve(repo, process.env.CARGO_TARGET_DIR || 'target');
const env = {
  ...process.env,
  ['CARGO_TARGET_' + key.toUpperCase() + '_LINKER']: compiler,
  ['CC_' + key]: join(tools, 'clang'),
  ['AR_' + key]: join(tools, 'llvm-ar'),
  ['CFLAGS_' + key]: '--target=' + clangTarget + '24',
};
function run(cmd, args) {
  const child = spawnSync(cmd, args, { cwd: repo, env, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(cmd + ' failed: ' + child.status);
}
const catalog=JSON.parse(readFileSync(join(repo,'crates/cordis-components.json'),'utf8'));
const components=catalog.filter(row=>row.platforms.includes('android')).map(row=>row.crate);
run('cargo', ['build', '--release', '--locked', ...components.flatMap(name=>['-p',name]), '--target', triple, '--target-dir', dest]);
mkdirSync(join(output, abi), { recursive: true });
for (const component of components) {
  const name = 'lib'+component.replaceAll('-','_')+'.so';
  run(join(tools, 'llvm-strip'), ['--strip-unneeded', '-o', join(output, abi, name), join(dest, triple, 'release', name)]);
}
