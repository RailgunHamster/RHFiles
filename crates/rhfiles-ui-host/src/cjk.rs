//! egui opens a face by index and doesn't perform Android's locale selection.
//! A single Noto TTC contains several drawings for the same Unicode character.
use ttf_parser::{fonts_in_collection, name_id, Face};

fn simplified_name(name: &str) -> bool {
    // Family and PostScript names differ in whitespace, case and style suffix.
    let family = name.split('-').next().unwrap_or_default().replace(' ', "");
    [
        "NotoSansCJKSC",
        "NotoSansSC",
        "SourceHanSansSC",
        "SourceHanSansCN",
    ]
    .iter()
    .any(|expected| family.eq_ignore_ascii_case(expected))
}

pub(crate) fn simplified_face(bytes: &[u8]) -> Option<u32> {
    let mut fallback = None;
    for index in 0..fonts_in_collection(bytes).unwrap_or(1) {
        let Ok(face) = Face::parse(bytes, index) else {
            continue;
        };
        if face.glyph_index('径').is_none() {
            continue;
        }
        fallback.get_or_insert(index);
        if face.names().into_iter().any(|entry| {
            matches!(
                entry.name_id,
                name_id::FAMILY | name_id::TYPOGRAPHIC_FAMILY | name_id::POST_SCRIPT_NAME
            ) && entry.to_string().is_some_and(|name| simplified_name(&name))
        }) {
            return Some(index);
        }
    }
    fallback
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn select_by_region_not_collection_position() {
        for name in [
            "Noto Sans CJK SC",
            "NotoSansCJKsc-Regular",
            "Noto Sans SC",
            "SourceHanSansCN-Regular",
        ] {
            assert!(simplified_name(name), "{name}");
        }
        for name in [
            "Noto Sans CJK JP",
            "NotoSansCJKKR-Regular",
            "Noto Sans CJK HK",
            "Noto Sans CJK TC",
            "NotoSansCJKSCExtra",
        ] {
            assert!(!simplified_name(name), "{name}");
        }
    }

    #[test]
    fn invalid_font_allows_the_next_candidate() {
        assert_eq!(simplified_face(&[]), None);
        assert_eq!(simplified_face(b"ttcf\0\x01\0\0\0\0\0\x02"), None);
    }
}
