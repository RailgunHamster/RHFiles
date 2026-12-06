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
function readClassSourceFile(buffer) {
  if (buffer.length < 16 || buffer.readUInt32BE(0) !== 0xCAFEBABE) return null;
  let offset = 8;
  const cpCount = buffer.readUInt16BE(offset);
  offset += 2;
  const utf8 = new Map();
  for (let i = 1; i < cpCount; i++) {
    const tag = buffer.readUInt8(offset++);
    switch (tag) {
      case 1: {
        const len = buffer.readUInt16BE(offset);
        offset += 2;
        utf8.set(i, buffer.subarray(offset, offset + len).toString('utf8'));
        offset += len;
        break;
      }
      case 3: case 4: case 9: case 10: case 11: case 12: case 17: case 18:
        offset += 4;
        break;
      case 5: case 6:
        offset += 8;
        i++;
        break;
      case 7: case 8: case 16: case 19: case 20:
        offset += 2;
        break;
      case 15:
        offset += 3;
        break;
      default:
        return null;
    }
  }
  offset += 6; // access_flags, this_class, super_class
  const interfacesCount = buffer.readUInt16BE(offset);
  offset += 2 + interfacesCount * 2;
  for (let section = 0; section < 2; section++) {
    const memberCount = buffer.readUInt16BE(offset);
    offset += 2;
    for (let m = 0; m < memberCount; m++) {
      offset += 6; // access_flags, name_index, descriptor_index
      const attrCount = buffer.readUInt16BE(offset);
      offset += 2;
      for (let a = 0; a < attrCount; a++) {
        offset += 2; // attr_name_index
        const attrLen = buffer.readUInt32BE(offset);
        offset += 4 + attrLen;
      }
    }
  }
  const classAttrCount = buffer.readUInt16BE(offset);
  offset += 2;
  for (let a = 0; a < classAttrCount; a++) {
    const nameIdx = buffer.readUInt16BE(offset);
    const attrLen = buffer.readUInt32BE(offset + 2);
    offset += 6;
    if (utf8.get(nameIdx) === 'SourceFile' && attrLen === 2) {
      const sourceIdx = buffer.readUInt16BE(offset);
      return utf8.get(sourceIdx) ?? null;
    }
    offset += attrLen;
  }
  return null;
}

const bySourceFile = new Map();
for (const name of compiled) {
  const sourceFile = readClassSourceFile(fs.readFileSync(path.join(pkg, name)));
  if (sourceFile) {
    let list = bySourceFile.get(sourceFile);
    if (!list) {
      list = [];
      bySourceFile.set(sourceFile, list);
    }
    list.push(name);
  }
}

const selected = fs.readdirSync(groups).filter(group => !onlyGroup || group === onlyGroup);
if (!selected.length) throw Error('Unknown managed feature');
fs.mkdirSync(output,{recursive:true});
for (const group of selected) {
  const ktFiles = fs.readdirSync(path.join(groups,group)).filter(file => file.endsWith('.kt'));
  const stems = ktFiles.map(file => file.slice(0,-3));
  const inputSet = new Set();
  for (const ktFile of ktFiles) {
    for (const cls of bySourceFile.get(ktFile) ?? []) {
      inputSet.add(cls);
    }
  }
  for (const name of compiled) {
    if (stems.some(stem => name === stem+'.class' || name.startsWith(stem+'$') || name === stem+'Kt.class' || name.startsWith(stem+'Kt$'))) {
      if (!bySourceFile.has(name) && !inputSet.has(name)) {
        // Fallback only when no SourceFile attribute matched
        const src = readClassSourceFile(fs.readFileSync(path.join(pkg, name)));
        if (!src) inputSet.add(name);
      }
    }
  }
  const inputs = [...inputSet].sort();
  if (!inputs.length) throw Error('Incomplete Kotlin build: '+group);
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
