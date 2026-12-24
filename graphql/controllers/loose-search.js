// Finds posters by how a word sounds, so "abhinandan" and "shradhanjali" find
// અભિનંદન and શ્રદ્ધાંજલી, and ઇ/ઈ or શ્રધ્ધાંજલિ/શ્રદ્ધાંજલી don't matter.
// Gujarati and Hindi words are written in English letters first; then both
// sides lose what people spell differently (aspiration, double letters, vowels).

// Offsets are the same in the Gujarati (0A80) and Devanagari (0900) blocks.
const CONSONANTS = {
  0x15: "k", 0x16: "kh", 0x17: "g", 0x18: "gh", 0x19: "n", 0x1a: "ch", 0x1b: "ch", 0x1c: "j", 0x1d: "z",
  0x1e: "n", 0x1f: "t", 0x20: "th", 0x21: "d", 0x22: "dh", 0x23: "n", 0x24: "t", 0x25: "th", 0x26: "d",
  0x27: "dh", 0x28: "n", 0x2a: "p", 0x2b: "f", 0x2c: "b", 0x2d: "bh", 0x2e: "m", 0x2f: "y", 0x30: "r",
  0x32: "l", 0x33: "l", 0x35: "v", 0x36: "sh", 0x37: "sh", 0x38: "s", 0x39: "h",
};
const VOWELS = {
  0x05: "a", 0x06: "a", 0x07: "i", 0x08: "i", 0x09: "u", 0x0a: "u", 0x0b: "ru", 0x0d: "e", 0x0f: "e",
  0x10: "ai", 0x11: "o", 0x13: "o", 0x14: "au",
};
const SIGNS = {
  0x3e: "a", 0x3f: "i", 0x40: "i", 0x41: "u", 0x42: "u", 0x43: "ru", 0x45: "e", 0x47: "e", 0x48: "ai",
  0x49: "o", 0x4b: "o", 0x4c: "au",
};

function toLatin(text) {
  let out = "";
  let open = false; // a consonant that still carries its own "a"
  for (const ch of String(text).normalize("NFC")) {
    const code = ch.codePointAt(0);
    const base = code >= 0x0a80 && code <= 0x0aff ? 0x0a80 : code >= 0x0900 && code <= 0x097f ? 0x0900 : 0;
    if (!base) {
      if (code === 0x200c || code === 0x200d) continue; // joiners inside a word
      out += ch;
      open = false;
      continue;
    }
    const at = code - base;
    if (CONSONANTS[at]) {
      out += (open ? "a" : "") + CONSONANTS[at];
      open = true;
    } else if (SIGNS[at]) {
      out += SIGNS[at];
      open = false;
    } else if (at === 0x4d) {
      open = false; // joined to the next letter
    } else {
      if (open) out += "a";
      open = false;
      if (VOWELS[at]) out += VOWELS[at];
      else if (at === 0x02) out += "n";
      else if (at >= 0x66 && at <= 0x6f) out += at - 0x66;
      else if (at === 0x64 || at === 0x65) out += " ";
    }
  }
  return out;
}

/** One spelling for the ways a word is written in English letters. */
function sound(word) {
  return word
    .replace(/ksh|x/g, "ks").replace(/gn|gy/g, "gn")
    .replace(/ph/g, "f").replace(/ch+/g, "c").replace(/ck|q/g, "k")
    .replace(/w/g, "v").replace(/z/g, "j").replace(/([bcdgjkpst])h/g, "$1")
    .replace(/m(?=[pbf])/g, "n")
    .replace(/a+/g, "a").replace(/ee|y$/g, "i").replace(/oo/g, "u")
    .replace(/([a-z])\1+/g, "$1");
}
const bones = (s) => s[0] + s.slice(1).replace(/[aeiou]/g, "");

function words(text) {
  return toLatin(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => {
      const s = sound(w);
      return { s: s.replace(/e/g, "a"), b: bones(s) };
    });
}

/** Does every word of the search start some word of the text? */
function matches(query, textWords) {
  return query.every((q) =>
    textWords.some((w) =>
      // Short words need their vowels too: "holi" is not "hal".
      q.b.length >= 3 ? w.b.startsWith(q.b) && w.s[0] === q.s[0] : q.s.length >= 2 && w.s.startsWith(q.s)
    )
  );
}

/** The words, and each pair written together: "ramnavami" finds રામ નવમી. */
function withPairs(list) {
  const pairs = [];
  for (let i = 1; i < list.length; i++) {
    const [a, b] = [list[i - 1], list[i]];
    if (/^\d|^[a-z]$/.test(a.s) || /^\d/.test(b.s)) continue; // dates and initials stay apart
    pairs.push({ s: a.s + b.s, b: a.b + bones(b.s) });
  }
  return list.concat(pairs);
}

/** Ids of the rows ({ id, texts }) that sound like the search. */
function soundsLike(search, rows) {
  const query = words(search);
  if (!query.length) return [];
  return rows.filter((r) => matches(query, withPairs(words(r.texts.filter(Boolean).join(" "))))).map((r) => r.id);
}

module.exports = { soundsLike, toLatin };
