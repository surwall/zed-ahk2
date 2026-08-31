/**
 * Returns the user-friendly "name" of the file instead of its path
 * @param path slash-delimited path (backslash, forward slash, or mixed)
 * @returns last segment of the path
 * @example ('c:\\Users\\mark\\myScript.ahk') => 'myScript.ahk'
 */
export const getFileNameOnly = (path: string): string => {
    const splitPath = path.split(/\\|\//);
    return splitPath[splitPath.length - 1];
};

/**
 * Converts a DBGp filename to a filesystem path.
 *
 * AutoHotkey's debugger reports filenames as URIs with a percent-encoded
 * drive letter, e.g. `file:///F%3A/good/test.ahk`. DAP `Source.path` must be
 * an absolute path, so decode it. Plain paths pass through unchanged.
 * @example ('file:///F%3A/good/test.ahk') => 'F:\\good\\test.ahk'
 */
export const dbgpFilenameToPath = (filename: string): string => {
    if (!filename) {
        return filename;
    }
    if (!/^file:\/\//i.test(filename)) {
        return filename;
    }
    let path = filename.slice('file://'.length);
    try {
        path = decodeURIComponent(path);
    } catch {
        // leave malformed escapes as-is
    }
    if (path.startsWith('/')) {
        path = path.slice(1);
    }
    // Windows drive letter: 'F:/good/test.ahk' -> 'F:\\good\\test.ahk'
    if (/^[a-zA-Z]:/.test(path)) {
        path = path.replace(/\//g, '\\');
    }
    return path;
};
