fn release_url(version: &str) -> Result<String, String> {
    let parts: Vec<_> = version.split('.').collect();
    if parts.len() != 3 || parts.iter().any(|part| part.is_empty() || !part.bytes().all(|c| c.is_ascii_digit())) {
        return Err("无效的发布版本".into());
    }
    Ok(format!("https://github.com/wzy1991/hermes_reader/releases/tag/v{version}"))
}

#[tauri::command]
pub fn open_release_page(version: String) -> Result<(), String> {
    let url = release_url(&version)?;
    open::that_detached(url).map_err(|_| "无法打开系统浏览器，请检查默认浏览器设置。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_destination_is_fixed_to_the_official_repository() {
        assert_eq!(release_url("0.1.2").unwrap(), "https://github.com/wzy1991/hermes_reader/releases/tag/v0.1.2");
        for invalid in ["", "1.2", "1..2", "1.2.3/../../other", "1.2.3?redirect=evil", "https://example.com"] {
            assert!(release_url(invalid).is_err());
        }
    }
}
