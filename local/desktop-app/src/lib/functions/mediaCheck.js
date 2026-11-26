import { invoke } from "@tauri-apps/api/core";

/**
 * What a file's first bytes say it is.
 * @param {string} path
 * @returns {Promise<{ kind: string | null, looks_like: string | null } | null>}
 */
export async function inspectMediaHeader(path) {
  try {
    return await invoke("inspect_media_header", { path });
  } catch (error) {
    console.warn("Could not read the start of", path, error);
    return null;
  }
}

/**
 * Moves files that are not real media (never uploaded) to the Recycle Bin. The Rust side still
 * re-hashes each one and only touches files directly in the synced folder.
 * @param {string} folder
 * @param {{ path: string, hash: string }[]} files
 * @returns {Promise<{ moved: string[], errors: string[] }>}
 */
export function moveNotMediaToRecycleBin(folder, files) {
  return invoke("move_uploaded_to_recycle_bin", { folder, files });
}
