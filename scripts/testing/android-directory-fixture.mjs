import fs from 'node:fs';
import path from 'node:path';

// Run alongside the real decoder inside the test page. Each browser suite
// supplies its own list_dir model with its own files and error conditions.
function installBatchTransport() {
  const bridge = window.__TAURI_INTERNALS__;
  if (!bridge) return;
  const invoke = bridge.invoke.bind(bridge);
  bridge.invoke = async (command, args) => {
    if (command !== 'list_dir_batch') return invoke(command, args);
    const {entries, ...directory} = await invoke('list_dir', args);
    const utf8 = new TextEncoder();
    const metadata = utf8.encode(JSON.stringify({...directory, entries: []}));
    const columns = entries.map(file => [file.name, file.path, file.kind, '', '', '']
      .map(value => utf8.encode(value ?? '')));
    const textSize = columns.flat().reduce((total, bytes) => total + bytes.length, 0);
    const headerSize = 24, recordSize = 64;
    const recordsStart = headerSize + metadata.length;
    let cursor = recordsStart + entries.length * recordSize;
    const bytes = new Uint8Array(cursor + textSize);
    const data = new DataView(bytes.buffer);
    const header = [0x42444852, 1, entries.length, recordSize, metadata.length, textSize];
    header.forEach((value, i) => data.setUint32(i * 4, value, true));
    bytes.set(metadata, headerSize);
    const missingTime = -(1n << 63n);
    entries.forEach((file, i) => {
      const row = recordsStart + i * recordSize;
      const flags = (file.isDir ? 1 : 0) | (file.hidden ? 2 : 0) | (file.isSymlink ? 16 : 0);
      data.setUint32(row, flags, true);
      data.setUint32(row + 4, file.mode ?? 0xffffffff, true);
      data.setBigUint64(row + 8, BigInt(file.size ?? 0), true);
      data.setBigInt64(row + 16, BigInt(file.modifiedMs ?? missingTime), true);
      data.setBigInt64(row + 24, missingTime, true);
      data.setBigUint64(row + 32, (1n << 64n) - 1n, true);
      columns[i].forEach((value, index) => {
        data.setUint32(row + 40 + 4 * index, value.length, true);
        bytes.set(value, cursor);
        cursor += value.length;
      });
    });
    return bytes.buffer;
  };
}

export function serveDirectoryFixture(pathname, root, res) {
  if (pathname !== '/js/directory-batch.js') return false;
  const decoder = fs.readFileSync(path.join(root, 'js/directory-batch.js'), 'utf8');
  res.writeHead(200, {'Content-Type': 'text/javascript; charset=utf-8'});
  res.end(decoder + '\n(' + installBatchTransport.toString() + ')();');
  return true;
}
