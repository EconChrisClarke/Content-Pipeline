// ============================================================================
// Content Pipeline -> Substack bookmarklet payload.
// Loaded (not run directly) by a small bookmarklet saved in your browser —
// see the setup instructions for the bookmarklet text itself.
//
// WHAT IT DOES:
//   Run this while sitting on ANY Substack post-editor page (a brand new
//   draft, or one you've already started). It sets the title/subtitle/tags/
//   cover image and builds the full body — including every inline image,
//   correctly captioned and sized — directly via Substack's own API.
//
//   ONE CLICK: in the Content Pipeline, a card's "Send to Substack" button
//   marks that card as the one to send (platforms.substack.queuedAt) and
//   opens a new Substack post. Clicking the bookmarklet there builds that
//   card straight away: no title prompt, no confirm, no "Done" alert. It
//   only stops to ask if (a) no card has been sent yet, in which case it
//   falls back to asking for a title, or (b) the draft you're on already
//   has a title or body, so it never silently overwrites real work.
//
// REQUIREMENTS:
//   The bookmarklet must set window.__CP_GH_TOKEN to your GitHub token
//   before loading this file (see setup instructions) — this file itself
//   lives in a public repo, so the token never goes in here.
// ============================================================================

(async function () {
  const GITHUB_TOKEN = window.__CP_GH_TOKEN;
  const GITHUB_OWNER = 'EconChrisClarke';
  const GITHUB_REPO = 'Content-Pipeline';
  const GITHUB_BRANCH = 'main';
  const API = 'https://econchrisclarke.substack.com/api/v1';

  if (!GITHUB_TOKEN) {
    alert('No GitHub token set — check the bookmarklet includes window.__CP_GH_TOKEN.');
    return;
  }

  // ---- figure out which draft we're on ----
  const match = location.pathname.match(/\/publish\/post\/(\d+)/);
  if (!match) {
    alert("Can't find a draft ID in this page's URL yet. If you just clicked \"New post,\" wait a second for Substack to finish creating the draft (its URL will change to include a number), then run this again.");
    return;
  }
  const draftId = match[1];

  // Everything past this point is wrapped in one try/catch — an early
  // failure (bad/expired token, cards.json unreachable, etc.) used to throw
  // uncaught and fail completely silently, which is indistinguishable from
  // the bookmarklet not running at all. Now it always surfaces an alert.
  try {

  // ---- GitHub helpers ----
  function ghHeaders() {
    return { 'Authorization': 'Bearer ' + GITHUB_TOKEN, 'Accept': 'application/vnd.github+json' };
  }
  function b64DecodeUnicode(str) { return decodeURIComponent(escape(atob(str))); }
  async function ghGetFile(path) {
    const res = await fetch('https://api.github.com/repos/' + GITHUB_OWNER + '/' + GITHUB_REPO + '/contents/' + path + '?ref=' + GITHUB_BRANCH, { headers: ghHeaders() });
    if (!res.ok) throw new Error('GitHub read failed: ' + res.status);
    return res.json();
  }

  // ---- inline markdown -> Substack marks ----
  function parseInline(str, marks) {
    marks = marks || [];
    const out = [];
    let i = 0;
    while (i < str.length) {
      if (str.startsWith('**', i)) {
        const end = str.indexOf('**', i + 2);
        if (end !== -1) { out.push(...parseInline(str.slice(i + 2, end), marks.concat([{ type: 'strong' }]))); i = end + 2; continue; }
      }
      if (str[i] === '*') {
        const end2 = str.indexOf('*', i + 1);
        if (end2 !== -1) { out.push(...parseInline(str.slice(i + 1, end2), marks.concat([{ type: 'em' }]))); i = end2 + 1; continue; }
      }
      if (str[i] === '[' && str[i + 1] === '^') {
        const closeRef = str.indexOf(']', i + 2);
        if (closeRef !== -1 && /^\d+$/.test(str.slice(i + 2, closeRef))) {
          // Substack's own footnote reference is a standalone node (not a
          // text run with a mark) — see FOOTNOTE_DEF_RE / the 'footnote'
          // node built in markdownToDoc below for the matching definition.
          out.push({ type: 'footnoteAnchor', attrs: { number: parseInt(str.slice(i + 2, closeRef), 10) } });
          i = closeRef + 1; continue;
        }
      }
      if (str[i] === '[') {
        const closeBracket = str.indexOf(']', i + 1);
        if (closeBracket !== -1 && str[closeBracket + 1] === '(') {
          const closeParen = str.indexOf(')', closeBracket + 2);
          if (closeParen !== -1) {
            const href = str.slice(closeBracket + 2, closeParen);
            const label = str.slice(i + 1, closeBracket);
            out.push(...parseInline(label, marks.concat([{ type: 'link', attrs: { href } }])));
            i = closeParen + 1; continue;
          }
        }
      }
      let j = i + 1;
      while (j < str.length && str[j] !== '*' && str[j] !== '[') j++;
      const node = { type: 'text', text: str.slice(i, j) };
      if (marks.length) node.marks = marks.slice();
      out.push(node);
      i = j;
    }
    return out;
  }
  function stripUnsupportedMarks(text) {
    return (text || '').replace(/<\/?u>/g, '');
  }
  // A block whose entire first line is "[^N]: <text>" is a footnote
  // definition, not an ordinary paragraph — mirrors the same regex the
  // main app uses (FOOTNOTE_DEF_RE in index.html) so numbering stays
  // consistent between the editor and this export.
  const FOOTNOTE_DEF_RE = /^\[\^(\d+)\]:\s*([\s\S]*)$/;

  // ---- image upload ----
  function blobToDataUri(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
  async function uploadImageToSubstack(repoPath) {
    const rawUrl = 'https://raw.githubusercontent.com/' + GITHUB_OWNER + '/' + GITHUB_REPO + '/' + GITHUB_BRANCH + '/' + repoPath;
    let blob = null, lastErr = null;
    const delays = [0, 1200, 2500];
    for (let i = 0; i < delays.length && !blob; i++) {
      if (delays[i]) await new Promise(r => setTimeout(r, delays[i]));
      try {
        const imgResp = await fetch(rawUrl + (i ? '?retry=' + i : ''));
        if (!imgResp.ok) throw new Error('HTTP ' + imgResp.status);
        blob = await imgResp.blob();
      } catch (e) { lastErr = e; }
    }
    if (!blob) throw new Error('Could not fetch image from GitHub: ' + repoPath + ' (' + (lastErr && lastErr.message) + ')');
    // Real pixel size, so Substack frames the image at its true aspect
    // ratio (it used to be hard-coded to 1456x819, which cropped any image
    // that wasn't 16:9 until you clicked "Edit photo").
    let width = null, height = null;
    try {
      const bmp = await createImageBitmap(blob);
      width = bmp.width; height = bmp.height;
      if (bmp.close) bmp.close();
    } catch (e) { /* fall back to Substack's defaults below */ }
    const dataUri = await blobToDataUri(blob);
    const form = new URLSearchParams();
    form.set('image', dataUri);
    const res = await fetch(API + '/image', { method: 'POST', credentials: 'include', body: form });
    if (!res.ok) throw new Error('Substack image upload failed: ' + res.status);
    const data = await res.json();
    return { url: data.url, width, height, bytes: blob.size };
  }

  // ---- markdown -> doc, with captions correctly embedded on the image node
  // itself from the start (this is the fix for the "captions not styled"
  // issue found the first time this was done by hand) ----
  async function markdownToDoc(markdown, uploadImageFn, onProgress) {
    const blocks = (markdown || '').split(/\n{2,}/);
    const HEADER_RE = /^(#{1,3})\s+([^\n]*)/;
    const out = [];
    // Collected as they're found, then emitted as real Substack 'footnote'
    // nodes after every other block — confirmed by inspecting a real
    // Substack draft's own JSON (via GET /api/v1/drafts/:id on a test post)
    // that footnote nodes render correctly wherever they sit in doc.content,
    // and that their content supports the same marks (bold/italic/links) as
    // any other paragraph. So there's no need to interleave them right
    // after the paragraph that references them — collecting them here and
    // appending them all at the end (sorted by number, matching how the
    // script text itself always keeps them at the very end) is sufficient.
    const footnoteDefs = [];
    // Images may end in a size marker: ![cap](path){sm|md|lg}  (full = no marker)
    const IMAGE_SIZE_RE = /\{(sm|md|lg)\}$/;
    const SIZE_RESIZE_WIDTH = { full: 728, sm: Math.round(728 * 0.35), md: Math.round(728 * 0.60), lg: Math.round(728 * 0.85) };
    function parseImageBlock(trimmed) {
      let t = trimmed, size = 'full';
      const m = IMAGE_SIZE_RE.exec(t);
      if (m) { size = m[1]; t = t.slice(0, -m[0].length); }
      if (!(t.startsWith('![') && t.endsWith(')'))) return null;
      const cut = t.lastIndexOf('](');
      if (cut === -1) return null;
      return { caption: t.slice(2, cut), path: t.slice(cut + 2, -1), size };
    }
    const imageBlocks = blocks.filter(b => parseImageBlock(b.trim()));
    let imgDone = 0;
    for (const block of blocks) {
      const trimmed = block.trim();
      if (!trimmed) continue;
      const imgInfo = parseImageBlock(trimmed);
      if (imgInfo) {
        const { caption, path, size } = imgInfo;
        imgDone++;
        if (onProgress) onProgress(imgDone, imageBlocks.length);
        try {
          const up = await uploadImageFn(path);
          const width = up.width || 1456, height = up.height || 819;
          // Never ask Substack to show an image wider than it really is.
          const resizeWidth = Math.min(SIZE_RESIZE_WIDTH[size], width);
          const content = [{
            type: 'image2',
            attrs: {
              src: up.url, srcNoWatermark: null, fullscreen: false, imageSize: 'normal',
              height: height, width: width, resizeWidth: resizeWidth, bytes: up.bytes || null,
              alt: caption || null, title: null, type: null, href: null,
              belowTheFold: false, topImage: false, internalRedirect: null,
              isProcessing: false, align: null, offset: false
            }
          }];
          if (caption) content.push({ type: 'caption', content: parseInline(caption) });
          out.push({ type: 'captionedImage', content });
        } catch (imgErr) {
          out.push({ type: 'paragraph', content: [{ type: 'text', text: '\u26A0\uFE0F Image failed to upload (' + path + '): ' + imgErr.message + ' \u2014 add it manually.' }] });
        }
        continue;
      }
      const fnDefMatch = FOOTNOTE_DEF_RE.exec(trimmed);
      if (fnDefMatch) {
        footnoteDefs.push({ num: parseInt(fnDefMatch[1], 10), text: fnDefMatch[2] });
        continue;
      }
      const headerMatch = HEADER_RE.exec(trimmed);
      if (headerMatch) {
        out.push({ type: 'heading', attrs: { level: headerMatch[1].length }, content: parseInline(headerMatch[2]) });
        continue;
      }
      const paraText = trimmed.replace(/\n/g, ' ');
      out.push({ type: 'paragraph', content: parseInline(paraText) });
    }
    footnoteDefs.sort((a, b) => a.num - b.num).forEach(fd => {
      out.push({
        type: 'footnote',
        attrs: { number: fd.num },
        content: [{ type: 'paragraph', attrs: { textAlign: null }, content: parseInline(fd.text) }]
      });
    });
    return out;
  }

  async function addTagToPost(postId, tagName) {
    const existingRes = await fetch(API + '/publication/post-tag', { credentials: 'include' });
    const existing = existingRes.ok ? await existingRes.json() : [];
    const found = (existing || []).find(t => t.name === tagName);
    let tagId;
    if (found) {
      tagId = found.id;
    } else {
      const createRes = await fetch(API + '/publication/post-tag', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: tagName })
      });
      if (!createRes.ok) throw new Error('Tag create failed: ' + createRes.status);
      tagId = (await createRes.json()).id;
    }
    await fetch(API + '/post/' + postId + '/tag/' + tagId, { method: 'POST', credentials: 'include' });
  }

  // ---- find the card ----
  const ghFile = await ghGetFile('data/cards.json');
  const data = JSON.parse(b64DecodeUnicode(ghFile.content));
  const cards = data.cards || [];

  // A small status box in the corner, so a one-click run still shows that
  // something is happening while images upload.
  const toast = document.createElement('div');
  toast.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#111827;color:#fff;font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:10px 14px;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.3);max-width:340px;';
  const say = (text) => { toast.textContent = text; if (!toast.isConnected) document.body.appendChild(toast); };

  // The card most recently sent with "Send to Substack" in the pipeline.
  const queued = cards
    .filter(c => !c.dead && c.platforms && c.platforms.substack && c.platforms.substack.queuedAt)
    .sort((a, b) => String(b.platforms.substack.queuedAt).localeCompare(String(a.platforms.substack.queuedAt)));

  let card = queued[0] || null;
  if (!card) {
    const query = prompt('No card has been sent from the Content Pipeline yet. Which card? (type part of the title)');
    if (query === null) return; // cancelled
    const q = query.trim().toLowerCase();
    const matches = cards.filter(c => (c.title || '').toLowerCase().includes(q));
    if (matches.length === 0) {
      alert('No card title matched "' + query + '".');
      return;
    } else if (matches.length === 1) {
      card = matches[0];
    } else {
      const list = matches.map((c, i) => (i + 1) + '. ' + c.title).join('\n');
      const choice = prompt('Multiple matches — enter the number:\n' + list);
      if (choice === null) return;
      const n = parseInt(choice, 10);
      if (!n || !matches[n - 1]) { alert('Not a valid choice.'); return; }
      card = matches[n - 1];
    }
  }

  // Only ask before overwriting if this draft already has something in it.
  let draftHasContent = false;
  try {
    const dRes = await fetch(API + '/drafts/' + draftId, { credentials: 'include' });
    if (dRes.ok) {
      const d = await dRes.json();
      const body = typeof d.draft_body === 'string' ? d.draft_body : JSON.stringify(d.draft_body || '');
      draftHasContent = !!(d.draft_title && d.draft_title.trim()) || /"text"\s*:\s*"[^"]*\S|"captionedImage"|"image2"/.test(body);
    }
  } catch (e) { draftHasContent = true; } // couldn't check, so be safe and ask
  if (draftHasContent && !confirm('This draft already has content. Replace it with "' + card.title + '"? (Title, subtitle, cover image and body will be overwritten.)')) {
    return;
  }

  say('Building "' + card.title + '"…');

  let coverImageUrl = null;
  if (card.coverImage && card.coverImage.path) {
    coverImageUrl = (await uploadImageToSubstack(card.coverImage.path)).url;
  }

    const script = stripUnsupportedMarks(card.script || '');
    const bodyContent = await markdownToDoc(script, uploadImageToSubstack, (done, total) => {
      document.title = 'Uploading images ' + done + '/' + total + '…';
      say('Uploading images ' + done + ' of ' + total + '…');
    });
    document.title = 'Saving…';
    say('Saving draft…');

    const putBody = {
      draft_title: card.title || 'Untitled',
      draft_subtitle: card.subtitle || '',
      draft_body: JSON.stringify({ type: 'doc', content: bodyContent })
    };
    if (coverImageUrl) putBody.cover_image = coverImageUrl;

    const res = await fetch(API + '/drafts/' + draftId, {
      method: 'PUT', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(putBody)
    });
    if (!res.ok) throw new Error('Draft update failed: ' + res.status + ' ' + (await res.text()));

    const tags = card.tags || [];
    for (const t of tags) {
      try { await addTagToPost(draftId, t); } catch (e) { /* one bad tag shouldn't sink the rest */ }
    }

    say('Done — reloading…');
    location.reload();
  } catch (err) {
    alert('Something went wrong: ' + err.message);
  }
})();
