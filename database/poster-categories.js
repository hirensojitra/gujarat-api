// One change, made once: a category for every poster on the public list, so the
// filter buttons find them. The API runs it when it starts.
//
// - A poster is only moved if its category is still the one it had when this
//   list was made ("was"); anything an admin changed since is left alone.
// - The old values are kept in one_time_changes.before, so it can be undone.
const pool = require("./index");

const NAME = "poster-categories-2026-12";

// [category, subcategory, { poster id: subcategory id it had (null = none) }]
const MOVES = [
  ["Festival", "New Year", {
    "1cvyrqccm": 28, // નૂતન વર્ષાભિનંદન
    "sn2oti3za": null, // સાલ મુબારક
    "zun6c3bkz": null, // સાલ મુબારક
    "dsu7fyr9i": null, // સાલ મુબારક
  }],
  ["Festival", "Holi", {
    "pv6l34x3x": null, // ઘૂળેટી | 14 - માર્ચ, 2025
    "b8xifl9ls": null, // હોલિકા દહન | 13 - માર્ચ, 2025
    "iubhjh8tu": null, // હોલિકા દહન | 13 - માર્ચ, 2025
    "4l7w7tefr": 28, // હોલિકા દહન | 13 - માર્ચ, 2025
  }],
  ["Festival", "Ganesh Chaturthi", {
    "tb3tpnpvr": null, // ગણેશ ચતુર્થી
  }],
  ["Festival", "Jayanti", {
    "um4rq3b61": null, // રામ નવમી | 06 - એપ્રિલ, 2025
    "ss8nfjczz": null, // રામ નવમી | 06 - એપ્રિલ, 2025
    "tv2jtk0pf": null, // રામ નવમી | 06 - એપ્રિલ, 2025
    "jens0ah0g": null, // શ્રી હનુમાન જન્મોત્સવ
    "sihn07auc": null, // શ્રી હનુમાન જયંતી
    "63969dwce": null, // શ્રી હનુમાન જયંતી
    "wqfcvi150": null, // શ્રી હનુમાન જયંતી
    "mw9x6ja7w": null, // जय बजरंगबली
    "980ubng2h": null, // આંબેડકર જયંતી - 14/04/2025
    "r9qp1kvv8": null, // આંબેડકર જયંતી - 14/04/2025
    "3m1n8uchd": 28, // મહાવીર જયંતી - 10/04/2025
    "2wn260cze": 28, // મહાવીર જયંતી - 10/04/2025
    "8irrmo1vv": null, // મહારાણા પ્રતાપ
  }],
  ["Festival", "Special Day", {
    "sea7age8s": null, // અખાત્રીજ
    "q7dblyews": 28, // વિશ્વ પર્યાવરણ દિન - 05 જૂન
    "5i5koj4x6": 28, // સ્વાતંત્ર દિન
    "tyd7d1tny": 28, // 80મો સ્વાતંત્ર્ય પર્વ - રાજ્ય મહોત્સવ
  }],
  ["Congratulations", "Congratulations", {
    "v69ok5u4v": 28, // તાલુકા પંચાયત અમરેલી ના નવનિયુક્ત પદાધિકારીઓને અભિનંદન
    "8p32c0zk5": 28, // તાલુકા પંચાયત અમરેલી ના નવનિયુક્ત ઉપપ્રમુખને અભિનંદન
    "rrk7limsk": 28, // તાલુકા પંચાયત અમરેલી ના નવનિયુક્ત કારોબારી ચેરમેનને અભિનંદન
    "z8w8ku6oo": 28, // તાલુકા પંચાયત અમરેલી ના નવનિયુક્ત પ્રમુખ ને અભિનંદન
    "kbxwc8d89": 9, // અભિનંદન વડેરા બેઠક ના ઉમેદવાર ગીતાબેન રમેશભાઈ માંડણકાને
    "suyg94dt0": 9, // અભિનંદન વડેરા બેઠક ના ઉમેદવાર ગીતાબેન રમેશભાઈ માંડણકાને
    "4snjedl9m": 9, // અભિનંદન આશિષ અકબરી
    "f5of4twg2": null, // નવા ખીજડીયા, ગ્રામ પંચાયત - 2025
    "41v6k5m57": 28, // શ્રી કૌશિક વેકરીયા
  }],
  ["Birthday", "Birthday", {
    "waoo1q2bm": null, // Birthday Poster
    "dv3maqfch": null, // Birthday Poster
  }],
  ["Events", "Invitation", {
    "2h9dzt9h8": 28, // ભારતીય જનતા પાર્ટી અમરેલી વિધાનસભા આયોજિત - નુતન વર્ષ સ્નેહમ
    "7owr95mzf": 6, // કેસરિયો શરદોત્સવ - સ્નેહભર્યું આમંત્રણ
    "tswt1jix2": 11, // અમરેલી તાલુકાનો ઐતિહસિક જળસંચય મહોત્સવ
    "q1tv7uoax": 6, // અમરેલી તાલુકાનો ઐતિહસિક જળસંચય મહોત્સવ
    "pbsbz2pkh": 6, // અમરેલી તાલુકાનો ઐતિહસિક જળસંચય મહોત્સવ
    "kic8ewwt7": 28, // સરદાર વલ્લભભાઈ પટેલની 150મી જન્મજયંતિ નિમિત્તે ભવ્ય પદયાત્રા
    "gyn05fbpp": 28, // સરદાર વલ્લભભાઈ પટેલની 150મી જન્મજયંતિ નિમિત્તે ભવ્ય પદયાત્રા
    "ipprtdxv1": 28, // જાહેર આમંત્રણ - ખોડલધામ પદયાત્રા અને સહકાર સભા
    "flaprk0yq": 28, // સૌના સરદાર – જય સરદાર!
    "rud3iqo7q": 28, // સરદાર સન્માન યાત્રા
    "4vdr5ulx0": 6, // સરદાર સન્માન યાત્રા
    "3ovo98zre": 28, // સ્વ. શામજીભાઈ મોલીયા ની ચોથી પુણ્ય તિથિ નિમિતે મહારક્તદાન કે
    "lttitis5s": null, // રામનવમી નિમિત્તે અમરેલી માં ભવ્ય બાઇક રેલી
    "waf00q8o2": null, // ભારતીય જનતા પાર્ટી - વડોદરા મહાનગર - યુવા મોરચો
    "jkggq62dx": null, // હાર્દિક સ્વાગત
    "yxlsyzal9": null, // નરેન્દ્રભાઈ મોદી નું અમરેલી માં સ્વાગત છે
    "4abyycny4": 28, // ભરત સુતરીયા - નામાંકન અને વિજય સંકલ્પ રેલી
    "tlx867efu": null, // આપણું બનાસ, આપણાં મોદી સાહેબ
    "w1oojsh8j": null, // સંતશ્રી પૂ.ભોજલરામબાપા નો ૨૩૯મો  પ્રાગટ્ય મહોત્સવ
    "zyanshuhr": null, // વિજય સંકલ્પ રેલી - ડો. રેખાબેન ચૌધરી
  }],
  ["Campaign", "Environmental", {
    "a6djm7rhz": 6, // એક પેડ માં કે નામ
  }],
  ["Campaign", "Election", {
    "mr1p5xfga": 6, // અમરેલી તાલુકાના દરેક ગામથી પોસ્ટર બનાવો, ભારતીય જનતા પાર્ટી 
    "8ljz3k93c": 6, // અમરેલી તાલુકાના દરેક ગામ દીઠ પોસ્ટર બનાવો અને ભારતીય જનતા પા
    "lqd9gtoda": 6, // કુકાવાવ તાલુકાના દરેક ગામ દીઠ પોસ્ટર બનાવો અને ભારતીય જનતા પ
    "puy1cm1lv": 6, // અમરેલી તાલુકાના દરેક ગામથી પોસ્ટર બનાવો, ભારતીય જનતા પાર્ટી 
    "354o9h0yd": 6, // પરિણામ બોલે છે, ફરીથી ભાજપ જીતે છે
    "l458d7v36": 6, // ૧ - આંકડિયા મોટાં બેઠક પરથી તાલુકા પંચાયત - અમરેલીના ઉમેદવાર
    "f0e8tifhk": 6, // ૨ - આંકડિયા મોટાં બેઠક પરથી જિલ્લા પંચાયત - અમરેલીના ઉમેદવાર
    "39jkrr5kl": 6, // ૫ - ગાવડકા બેઠક પરથી તાલુકા પંચાયત - અમરેલીના ઉમેદવાર
    "gtwaktoah": 6, // ૧૬ - વડેરા બેઠક પરથી તાલુકા પંચાયત - અમરેલીના ઉમેદવાર
    "imc5ma2po": 6, // મારો વિસ્તાર, મારું ગર્વ
    "77d9qfa1e": 6, // મારો વિસ્તાર, મારો ગર્વ
    "u8psxa2h6": 28, // ગ્રામ પંચાયત ચૂંટણી - 2025
    "xljoqpw0i": null, // ગ્રામ પંચાયત ચૂંટણી - 2025
    "e9517kngp": null, // નવા ખીજડીયા - 2025
    "vf7ns1nfw": null, // ભરત સુતરીયા - ઉમેદવાર અમરેલી લોકસભા
  }],
  ["Campaign", "Social Media Poster", {
    "dzfladpip": 28, // કૌશિક વેકરીયા
    "1aoq6d2pn": 28, // શ્રી કૌશિકભાઈ વેકરિયા ના પ્રયાસોથી અમરેલીમાં વહી રહી છે સર્વ
    "weugpj8sp": 28, // સુવિચાર
  }],
  ["Shradhanjali", "બેસણું", {
    "h7kk0lsao": 31, // શ્રદ્ધાંજલી
    "r8w72rqah": null, // શ્રદ્ધાંજલી
    "pw6xfsdor": null, // શ્રદ્ધાંજલી
  }],
];

async function findOrAdd(db, table, name, categoryId) {
  const mine = categoryId ? "AND category_id = $2" : "";
  const args = categoryId ? [name, categoryId] : [name];
  const found = await db.query(
    `SELECT id FROM ${table} WHERE LOWER(TRIM(name)) = LOWER($1::text) ${mine} ORDER BY id LIMIT 1`,
    args
  );
  if (found.rows.length) return found.rows[0].id;
  const added = categoryId
    ? await db.query(
        `INSERT INTO poster_subcategories (name, description, category_id, active) VALUES ($1::text, $1::text, $2, TRUE) RETURNING id`,
        args
      )
    : await db.query(`INSERT INTO poster_categories (name, description, active) VALUES ($1::text, $1::text, TRUE) RETURNING id`, args);
  return added.rows[0].id;
}

async function assignPosterCategories() {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query(
      `CREATE TABLE IF NOT EXISTS one_time_changes (
         name TEXT PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now(), before JSONB)`
    );
    const claim = await db.query("INSERT INTO one_time_changes (name) VALUES ($1) ON CONFLICT DO NOTHING", [NAME]);
    if (!claim.rowCount) {
      await db.query("ROLLBACK");
      return;
    }
    const before = {};
    for (const [category, subcategory, posters] of MOVES) {
      const categoryId = await findOrAdd(db, "poster_categories", category);
      const subId = await findOrAdd(db, "poster_subcategories", subcategory, categoryId);
      for (const [id, was] of Object.entries(posters)) {
        if (was === subId) continue;
        const { rowCount } = await db.query(
          "UPDATE post_details SET subcategory_id = $1 WHERE id = $2 AND subcategory_id::text IS NOT DISTINCT FROM $3::text",
          [subId, id, was]
        );
        if (rowCount) before[id] = was;
      }
    }
    await db.query("UPDATE one_time_changes SET before = $2 WHERE name = $1", [NAME, JSON.stringify(before)]);
    await db.query("COMMIT");
    console.log(`Poster categories: ${Object.keys(before).length} posters moved.`);
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    console.error("Poster categories were not changed:", err.message);
  } finally {
    db.release();
  }
}

module.exports = { assignPosterCategories };
