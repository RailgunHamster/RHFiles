fn has_known_binary_signature(bytes: &[u8]) -> bool {
    const SIGNATURES: &[&[u8]] = &[
        b"MZ",                               // Windows executable / DLL
        b"PK\x03\x04",                       // ZIP / JAR / Office document
        b"PK\x05\x06",                       // Empty ZIP archive
        b"PK\x07\x08",                       // Spanned ZIP archive
        b"\x7fELF",                          // ELF executable
        b"%PDF-",                            // PDF document
        b"\x89PNG\r\n\x1a\n",                // PNG image
        b"\xff\xd8\xff",                     // JPEG image
        b"GIF87a",                           // GIF image
        b"GIF89a",                           // GIF image
        b"\x1f\x8b",                         // Gzip archive
        b"7z\xbc\xaf\x27\x1c",               // 7-Zip archive
        b"Rar!\x1a\x07",                     // RAR archive
        b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", // OLE compound document
        b"SQLite format 3\0",                // SQLite database
        b"\0asm",                            // WebAssembly module
        b"\xca\xfe\xba\xbe",                 // Java class / Mach-O universal binary
        b"\xfe\xed\xfa\xce",                 // Mach-O binary
        b"\xfe\xed\xfa\xcf",                 // 64-bit Mach-O binary
        b"\xce\xfa\xed\xfe",                 // Little-endian Mach-O binary
        b"\xcf\xfa\xed\xfe",                 // Little-endian 64-bit Mach-O binary
    ];

    SIGNATURES
        .iter()
        .any(|signature| bytes.starts_with(signature))
}

pub fn is_probably_text_content(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return true;
    }

    if has_known_binary_signature(bytes) {
        return false;
    }

    // UTF-16/UTF-32 cannot currently be rendered correctly by read_file_text.
    if bytes.starts_with(&[0xff, 0xfe])
        || bytes.starts_with(&[0xfe, 0xff])
        || bytes.starts_with(&[0x00, 0x00, 0xfe, 0xff])
        || bytes.starts_with(&[0xff, 0xfe, 0x00, 0x00])
    {
        return false;
    }

    let content = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    if content.contains(&0) {
        return false;
    }

    let suspicious_controls = content
        .iter()
        .filter(|byte| {
            **byte < 0x20 && !matches!(**byte, b'\t' | b'\n' | b'\x0c' | b'\r' | b'\x1b')
        })
        .count();

    // ANSI escape bytes are valid in logs. Other controls are accepted only
    // when they make up no more than roughly two percent of the sample.
    suspicious_controls == 0 || suspicious_controls * 50 <= content.len()
}
