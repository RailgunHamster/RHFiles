// Compile the Activity providers produced by the regular Kotlin build into
// individual DEX files. Use the same release checkout and Gradle variant as the
// APK. Each file includes the provider's nested classes and compiled lambdas.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const [classes, output, onlyGroup] = process.argv.slice(2);
if (!classes || !output) throw Error('Expected a Kotlin classes directory and DEX output directory');
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME,'bin','java') : 'java';
const d8 = path.join(sdk,'build-tools','36.0.0','lib','d8.jar');
const platform = path.join(sdk,'platforms','android-36','android.jar');
const groups = path.join(repo, 'android/managed');
const pkg = path.join(classes,'com/railgunhamster/rhfiles');
const compiled = fs.readdirSync(pkg).filter(name => name.endsWith('.class'));
const selected = fs.readdirSync(groups).filter(group => !onlyGroup || group === onlyGroup);
if (!selected.length) throw Error('Unknown managed feature');
fs.mkdirSync(output,{recursive:true});
for (const group of selected) {
  const stems = fs.readdirSync(path.join(groups,group)).filter(file => file.endsWith('.kt')).map(file => file.slice(0,-3));
  const inputs = compiled.filter(name => stems.some(stem => name === stem+'.class' || name.startsWith(stem+'$')));
  if (!inputs.length || !stems.every(stem => inputs.includes(stem+'.class'))) throw Error('Incomplete Kotlin build: '+group);
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'rhfiles-dex-'));
  try {
    execFileSync(java,['-cp',d8,'com.android.tools.r8.D8','--release','--min-api','24','--lib',platform,
      '--classpath',path.resolve(classes),'--output',scratch,...inputs.map(name=>path.resolve(pkg,name))],{stdio:'inherit'});
    if (fs.existsSync(path.join(scratch,'classes2.dex'))) throw Error('Multi-DEX feature exceeds its ABI limit: '+group);
    fs.copyFileSync(path.join(scratch,'classes.dex'),path.join(output,'jvm-'+group+'.dex'));
  } finally {
    fs.rmSync(scratch,{recursive:true,force:true});
  }
}
