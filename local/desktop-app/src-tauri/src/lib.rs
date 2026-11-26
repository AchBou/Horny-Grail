use std::fs::{self, File};
use std::io::{BufReader, Read, Cursor};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};
use image::{DynamicImage, ImageOutputFormat, imageops::FilterType, GenericImageView, RgbaImage, RgbImage};
use tauri::{Manager, path::BaseDirectory};
use wait_timeout::ChildExt;

// Commands that are not async run on the main thread in Tauri 2, which freezes the window
// while they work. These do heavy file I/O or decoding, so each one is async and hands its
// work to a blocking-task thread.
async fn run_blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("background task failed: {}", e))?
}

#[tauri::command]
async fn compute_sha256_streaming(path: String) -> Result<String, String> {
    run_blocking(move || sha256_file(&path)).await
}

fn sha256_file(path: &str) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("failed to open file: {}", e))?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024 * 4]; // 4 MiB buffer

    loop {
        let n = reader.read(&mut buffer).map_err(|e| format!("failed to read file: {}", e))?;
        if n == 0 { break; }
        hasher.update(&buffer[..n]);
    }

    let result = hasher.finalize();
    Ok(hex::encode(result))
}



fn flatten_to_white(img: &DynamicImage) -> RgbImage {
    // Convert to RGBA first (alpha = 255 if originally opaque)
    let rgba: RgbaImage = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut out = RgbImage::new(w, h);
    for (x, y, p) in rgba.enumerate_pixels() {
        let [r, g, b, a] = p.0;
        let a_f = (a as f32) / 255.0;
        let r_out = (r as f32 * a_f + 255.0 * (1.0 - a_f)).round() as u8;
        let g_out = (g as f32 * a_f + 255.0 * (1.0 - a_f)).round() as u8;
        let b_out = (b as f32 * a_f + 255.0 * (1.0 - a_f)).round() as u8;
        out.put_pixel(x, y, image::Rgb([r_out, g_out, b_out]));
    }
    out
}

fn fit_on_square_canvas(img: &DynamicImage, size: u32) -> RgbImage {
    let (w, h) = img.dimensions();
    let scale_w = size as f32 / w as f32;
    let scale_h = size as f32 / h as f32;
    let scale = scale_w.min(scale_h);
    let tw = (w as f32 * scale).round().max(1.0) as u32;
    let th = (h as f32 * scale).round().max(1.0) as u32;

    let resized = img.resize(tw, th, FilterType::Lanczos3);
    let rgb = flatten_to_white(&resized);
    let mut canvas = RgbImage::from_pixel(size, size, image::Rgb([255, 255, 255]));
    let x_offset = (size - tw) / 2;
    let y_offset = (size - th) / 2;

    for (x, y, pixel) in rgb.enumerate_pixels() {
        canvas.put_pixel(x + x_offset, y + y_offset, *pixel);
    }

    canvas
}

#[tauri::command]
async fn generate_thumbnail(path: String, max_dimension: Option<u32>, quality_hint: Option<u8>) -> Result<Vec<u8>, String> {
    run_blocking(move || image_thumbnail(&path, max_dimension, quality_hint)).await
}

fn image_thumbnail(path: &str, max_dimension: Option<u32>, quality_hint: Option<u8>) -> Result<Vec<u8>, String> {
    let max_dim = max_dimension.unwrap_or(150);
    let quality = quality_hint.unwrap_or(88);

    // Decode image
    let img = image::open(path).map_err(|e| format!("failed to decode image: {}", e))?;

    let rgb = fit_on_square_canvas(&img, max_dim);

    // Encode JPEG into memory
    let mut jpeg_bytes: Vec<u8> = Vec::new();
    {
        let mut cursor = Cursor::new(&mut jpeg_bytes);
        let dyn_img = DynamicImage::ImageRgb8(rgb);
        dyn_img
            .write_to(&mut cursor, ImageOutputFormat::Jpeg(quality as u8))
            .map_err(|e| format!("failed to encode jpeg: {}", e))?;
    }

    Ok(jpeg_bytes)
}

fn resolve_ffmpeg_path(app: &tauri::AppHandle) -> String {
    app.path()
        .resolve("binaries/ffmpeg.exe", BaseDirectory::Resource)
        .ok()
        .filter(|path| path.exists())
        .and_then(|path| path.to_str().map(|value| value.to_string()))
        .unwrap_or_else(|| "ffmpeg".to_string())
}

#[tauri::command]
async fn generate_video_thumbnail(app: tauri::AppHandle, path: String, max_dimension: Option<u32>, quality_hint: Option<u8>) -> Result<Vec<u8>, String> {
    let ffmpeg_path = resolve_ffmpeg_path(&app);
    run_blocking(move || video_thumbnail(&ffmpeg_path, &path, max_dimension, quality_hint)).await
}

fn video_thumbnail(ffmpeg_path: &str, path: &str, max_dimension: Option<u32>, quality_hint: Option<u8>) -> Result<Vec<u8>, String> {
    let max_dim = max_dimension.unwrap_or(320).clamp(1, 4096);
    let quality = quality_hint.unwrap_or(90).clamp(1, 100);
    // ffmpeg's q:v is inverse quality; keep high quality but bounded file size.
    let jpeg_quality = ((101_u16.saturating_sub(quality as u16)) / 10).clamp(2, 10).to_string();
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("failed to build temporary thumbnail name: {}", e))?
        .as_millis();
    let out_path = std::env::temp_dir().join(format!(
        "horny-grail-thumb-{}-{}.jpg",
        std::process::id(),
        now_ms
    ));
    let out_path_string = out_path
        .to_str()
        .ok_or_else(|| "temporary thumbnail path is not valid UTF-8".to_string())?
        .to_string();
    let filter = format!(
        "scale={0}:{0}:force_original_aspect_ratio=decrease,pad={0}:{0}:(ow-iw)/2:(oh-ih)/2:color=0x111827",
        max_dim
    );

    let mut child = Command::new(ffmpeg_path)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            "0.15",
            "-i",
            path,
            "-frames:v",
            "1",
            "-vf",
            &filter,
            "-q:v",
            &jpeg_quality,
            "-update",
            "1",
            &out_path_string,
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to start ffmpeg: {}", e))?;

    let status = match child
        .wait_timeout(Duration::from_secs(15))
        .map_err(|e| format!("failed while waiting for ffmpeg: {}", e))?
    {
        Some(status) => status,
        None => {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(&out_path);
            return Err("ffmpeg thumbnail generation timed out".to_string());
        }
    };

    if !status.success() {
        let mut stderr = String::new();
        if let Some(mut pipe) = child.stderr.take() {
            let _ = pipe.read_to_string(&mut stderr);
        }
        let _ = fs::remove_file(&out_path);
        return Err(format!(
            "ffmpeg thumbnail generation failed{}",
            if stderr.trim().is_empty() {
                String::new()
            } else {
                format!(": {}", stderr.trim())
            }
        ));
    }

    let bytes = fs::read(&out_path).map_err(|e| format!("failed to read generated thumbnail: {}", e))?;
    let _ = fs::remove_file(&out_path);
    if bytes.is_empty() {
        return Err("ffmpeg generated an empty thumbnail".to_string());
    }

    Ok(bytes)
}

/// What a file's first bytes say it is. `kind` is the media type the bytes match (whatever the
/// file is named), or None; `looks_like` describes what the bytes look like instead.
#[derive(serde::Serialize, Debug, PartialEq)]
struct MediaHeader {
    kind: Option<&'static str>,
    looks_like: Option<&'static str>,
}

fn sniff_media(bytes: &[u8]) -> MediaHeader {
    let kind = if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpeg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("png")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else if bytes.starts_with(b"BM") {
        Some("bmp")
    } else if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        Some("tiff")
    } else if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        Some("webm")
    } else if bytes.len() >= 8 && &bytes[4..8] == b"ftyp" {
        Some("mp4")
    } else {
        None
    };
    if kind.is_some() {
        return MediaHeader { kind, looks_like: None };
    }

    let text = String::from_utf8_lossy(bytes);
    let start = text.trim_start_matches('\u{feff}').trim_start().to_ascii_lowercase();
    let looks_like = if bytes.is_empty() {
        "an empty file"
    } else if start.starts_with("<!doctype") || start.starts_with("<html") {
        "a web page"
    } else if start.starts_with('{') || start.starts_with('<') {
        "a text file"
    } else {
        "unknown data"
    };
    MediaHeader { kind: None, looks_like: Some(looks_like) }
}

/// Reads only the first bytes of a file to tell real media from look-alikes (for example a web
/// page saved with a .webm name), so they can be flagged before anything is uploaded.
#[tauri::command]
async fn inspect_media_header(path: String) -> Result<MediaHeader, String> {
    run_blocking(move || {
        let mut file = File::open(&path).map_err(|e| format!("{}: {}", path, e))?;
        let mut buffer = [0u8; 32];
        let mut read = 0;
        while read < buffer.len() {
            let n = file.read(&mut buffer[read..]).map_err(|e| format!("{}: {}", path, e))?;
            if n == 0 {
                break;
            }
            read += n;
        }
        Ok(sniff_media(&buffer[..read]))
    })
    .await
}

/// A file the uploader may remove from the PC: where it is, and the hash the server confirmed.
#[derive(serde::Deserialize)]
struct UploadedFile {
    path: String,
    hash: String,
}

/// Checks that `path` is a file directly inside `folder` and still hashes to `expected_hash`,
/// so only the bytes the server confirmed can be removed, and nothing outside the synced folder.
fn verify_removable(folder: &Path, path: &str, expected_hash: &str) -> Result<PathBuf, String> {
    let file = fs::canonicalize(path).map_err(|e| format!("{}: {}", path, e))?;
    if !file.is_file() {
        return Err(format!("{}: not a file", path));
    }
    if file.parent() != Some(folder) {
        return Err(format!("{}: not inside the synced folder", path));
    }
    let actual = sha256_file(path)?;
    if !actual.eq_ignore_ascii_case(expected_hash) {
        return Err(format!("{}: changed since it was uploaded", path));
    }
    Ok(file)
}

/// Moves uploaded files from the synced folder to the Recycle Bin. Each file is checked first
/// (see `verify_removable`); files that fail the check stay where they are. Returns the paths
/// that were moved and an error per file that was kept.
#[tauri::command]
async fn move_uploaded_to_recycle_bin(folder: String, files: Vec<UploadedFile>) -> Result<RecycleResult, String> {
    run_blocking(move || {
        let folder = fs::canonicalize(&folder).map_err(|e| format!("synced folder: {}", e))?;
        let mut result = RecycleResult::default();
        let mut verified = Vec::new();
        for file in files {
            match verify_removable(&folder, &file.path, &file.hash) {
                Ok(resolved) => verified.push((file.path, resolved)),
                Err(error) => result.errors.push(error),
            }
        }
        // One call per file, so one locked file does not keep the rest from moving.
        for (original, resolved) in verified {
            match trash::delete(&resolved) {
                Ok(()) => result.moved.push(original),
                Err(error) => result.errors.push(format!("{}: {}", original, error)),
            }
        }
        Ok(result)
    })
    .await
}

#[derive(serde::Serialize, Default)]
struct RecycleResult {
    moved: Vec<String>,
    errors: Vec<String>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            compute_sha256_streaming,
            generate_thumbnail,
            generate_video_thumbnail,
            inspect_media_header,
            move_uploaded_to_recycle_bin
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::io::Write;
    use std::path::PathBuf;

    fn temp_file(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("horny-grail-tests-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    #[test]
    fn sniff_recognises_every_supported_media_type() {
        let cases: [(&[u8], &str); 9] = [
            (&[0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10], "jpeg"),
            (&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0], "png"),
            (b"GIF89a....", "gif"),
            (b"RIFF\x10\0\0\0WEBPVP8 ", "webp"),
            (b"BM6\0\0\0", "bmp"),
            (b"II*\0\x08\0", "tiff"),
            (&[0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42], "webm"),
            (b"\0\0\0\x20ftypisom", "mp4"),
            (b"\0\0\0\x14ftypqt  ", "mp4"),
        ];
        for (bytes, kind) in cases {
            assert_eq!(sniff_media(bytes), MediaHeader { kind: Some(kind), looks_like: None }, "{kind}");
        }
    }

    #[test]
    fn sniff_tells_what_a_fake_media_file_really_is() {
        assert_eq!(sniff_media(b"<!DOCTYPE html><html>").looks_like, Some("a web page"));
        assert_eq!(sniff_media(b"\xEF\xBB\xBF  <html lang=en>").looks_like, Some("a web page"));
        assert_eq!(sniff_media(b"{\"error\":\"expired\"}").looks_like, Some("a text file"));
        assert_eq!(sniff_media(b"").looks_like, Some("an empty file"));
        assert_eq!(sniff_media(&[0x00, 0x01, 0x02, 0x03, 0x04]).looks_like, Some("unknown data"));
        assert_eq!(sniff_media(b"<!DOCTYPE html>").kind, None);
    }

    #[test]
    fn sha256_matches_the_standard_test_vector() {
        let path = temp_file("abc.txt");
        File::create(&path).unwrap().write_all(b"abc").unwrap();

        let hex = sha256_file(path.to_str().unwrap()).unwrap();

        assert_eq!(hex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn sha256_streams_files_larger_than_its_buffer() {
        // 9 MiB of a repeating pattern spans several 4 MiB reads.
        let path = temp_file("large.bin");
        let data: Vec<u8> = (0..9 * 1024 * 1024).map(|i| (i % 251) as u8).collect();
        fs::write(&path, &data).unwrap();

        let expected = hex::encode(Sha256::digest(&data));

        let actual = sha256_file(path.to_str().unwrap()).unwrap();
        let _ = fs::remove_file(&path);
        assert_eq!(actual, expected);
    }

    #[test]
    fn sha256_reports_a_missing_file() {
        let err = sha256_file(temp_file("does-not-exist").to_str().unwrap()).unwrap_err();
        assert!(err.contains("failed to open file"), "{err}");
    }

    #[test]
    fn thumbnail_is_a_square_jpeg_with_transparency_flattened_to_white() {
        // A wide, fully transparent PNG: the thumbnail must be square and white, not black.
        let path = temp_file("wide.png");
        RgbaImage::from_pixel(400, 100, Rgba([0, 0, 0, 0]))
            .save_with_format(&path, ImageFormat::Png)
            .unwrap();

        let bytes = image_thumbnail(path.to_str().unwrap(), Some(64), Some(90)).unwrap();
        let thumb = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg).unwrap().to_rgb8();

        assert_eq!(&bytes[..2], &[0xFF, 0xD8], "JPEG magic");
        assert_eq!(thumb.dimensions(), (64, 64));
        let centre = thumb.get_pixel(32, 32);
        assert!(centre.0.iter().all(|c| *c > 240), "expected white, got {:?}", centre.0);
    }

    #[test]
    fn thumbnail_rejects_files_that_are_not_images() {
        let path = temp_file("not-an-image.png");
        fs::write(&path, b"plain text").unwrap();

        let err = image_thumbnail(path.to_str().unwrap(), None, None).unwrap_err();
        assert!(err.contains("failed to decode image"), "{err}");
    }

    // "abc" hashes to this value (see the SHA-256 test vector above).
    const ABC_HASH: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    fn synced_folder(name: &str) -> PathBuf {
        let dir = temp_file(name);
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("photo.jpg"), b"abc").unwrap();
        fs::write(dir.join("sub").join("nested.jpg"), b"abc").unwrap();
        fs::canonicalize(dir).unwrap()
    }

    #[test]
    fn removable_when_inside_the_folder_and_unchanged() {
        let folder = synced_folder("removable-ok");
        let path = folder.join("photo.jpg");

        let resolved = verify_removable(&folder, path.to_str().unwrap(), &ABC_HASH.to_uppercase()).unwrap();
        assert_eq!(resolved, path);
    }

    #[test]
    fn keeps_a_file_whose_contents_changed_after_upload() {
        let folder = synced_folder("removable-changed");
        let path = folder.join("photo.jpg");
        fs::write(&path, b"edited").unwrap();

        let err = verify_removable(&folder, path.to_str().unwrap(), ABC_HASH).unwrap_err();
        assert!(err.contains("changed since it was uploaded"), "{err}");
    }

    #[test]
    fn keeps_files_outside_the_synced_folder() {
        let folder = synced_folder("removable-outside");
        let nested = folder.join("sub").join("nested.jpg");
        let escaped = folder.join("sub").join("..").join("..").join("elsewhere.jpg");
        fs::write(folder.parent().unwrap().join("elsewhere.jpg"), b"abc").unwrap();

        for path in [nested, escaped] {
            let err = verify_removable(&folder, path.to_str().unwrap(), ABC_HASH).unwrap_err();
            assert!(err.contains("not inside the synced folder"), "{err}");
        }
    }

    #[test]
    fn keeps_folders_and_missing_files() {
        let folder = synced_folder("removable-kinds");

        assert!(verify_removable(&folder, folder.join("sub").to_str().unwrap(), ABC_HASH).unwrap_err().contains("not a file"));
        assert!(verify_removable(&folder, folder.join("gone.jpg").to_str().unwrap(), ABC_HASH).is_err());
    }
}
