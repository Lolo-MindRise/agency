// The files a patch changes, read from its headers.
/** A name as git and diff write it: "quoted" with C escapes when it has unusual characters. */
function unquote(name) {
    if (!name.startsWith('"'))
        return name;
    if (!name.endsWith('"') || name.length < 2)
        return null;
    const bytes = [];
    const body = name.slice(1, -1);
    const letters = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11 };
    for (let i = 0; i < body.length; i++) {
        const c = body[i] ?? '';
        if (c !== '\\') {
            bytes.push(...Buffer.from(c));
            continue;
        }
        const oct = /^[0-7]{3}/.exec(body.slice(i + 1))?.[0];
        const next = body[i + 1] ?? '';
        if (oct !== undefined)
            bytes.push(parseInt(oct, 8));
        else
            bytes.push(letters[next] ?? next.charCodeAt(0));
        i += oct?.length ?? 1;
    }
    return Buffer.from(bytes).toString('utf8');
}
/** The name without its first `strip` parts, as -p does; the last part when there are fewer. */
function stripped(name, strip) {
    const parts = name.split(/\/+/);
    return parts.slice(Math.min(strip, parts.length - 1)).join('/');
}
/** Both names of a `diff --git a/x b/x` line when they are the same file. */
function gitName(rest, strip) {
    for (let i = rest.indexOf(' '); i >= 0; i = rest.indexOf(' ', i + 1)) {
        const left = unquote(rest.slice(0, i));
        const right = unquote(rest.slice(i + 1));
        if (left === null || right === null)
            continue;
        const l = stripped(left, strip);
        if (l === stripped(right, strip))
            return l;
    }
    return null;
}
/** Every file the patch names, or null when the guard cannot read it: encoded, or without headers. */
export function filesIn(text, strip) {
    if (/^content-transfer-encoding:\s*(base64|quoted-printable)/im.test(text))
        return null;
    const files = new Map();
    const note = (name, deletes) => {
        files.set(name, deletes);
    };
    const lines = text.split(/\r?\n/);
    let current = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        const next = lines[i + 1] ?? '';
        if (line.startsWith('diff --git ')) {
            current = gitName(line.slice(11), strip);
            if (current !== null)
                note(current, false);
            continue;
        }
        if (line.startsWith('deleted file mode') && current !== null)
            note(current, true);
        // git writes these two without the a/ and b/ parts.
        const moved = /^(rename|copy) (from|to) (.+)$/.exec(line);
        if (moved !== null) {
            const name = unquote(moved[3] ?? '');
            if (name === null)
                return null;
            if (moved[1] === 'rename' || moved[2] === 'to')
                note(name, moved[2] === 'from');
            continue;
        }
        const context = line.startsWith('*** ') && next.startsWith('--- ');
        if (!context && !(line.startsWith('--- ') && next.startsWith('+++ ')))
            continue;
        // A date can follow the name after a tab.
        const [from, to] = [line, next].map((l) => unquote(l.slice(4).replace(/\t.*$/, '').trimEnd()));
        if (from === null || to === null || from === undefined || to === undefined)
            return null;
        if (from !== '/dev/null')
            note(stripped(from, strip), to === '/dev/null');
        if (to !== '/dev/null')
            note(stripped(to, strip), false);
        i++;
    }
    if (files.size === 0 && text.trim() !== '')
        return null;
    return [...files].map(([name, deletes]) => ({ name, deletes }));
}
