"""Visual fit check: does every object on a stage show something its scene talks about?

The layout check catches overlaps; this one catches a picture that doesn't match the words,
like a bank-counter analogy drawn with a shop front. For each stage object it collects the
words that describe it (its kind, its icon or logo name, its label and sub) and looks for one
of them in what the scene says (heading, kicker, captions, mapping rows, text and title
parts). An object none of whose words appear is reported.

  python3 fitcheck.py script.json      prints the problems, exit code 1 if there are any
"""
import json
import re
import sys

# words that a scene would use when this object is what it is talking about
KIND_WORDS = {
    "pod": "pod kubernetes k8s container service app application instance replica microservice server backend api worker node "
           "deployment process jvm",
    "server": "server service backend app application api instance host machine worker process jvm node",
    "lb": "load balancer gateway ingress proxy router traffic route nginx",
    "db": "database postgres postgresql sql table row query transaction connection index schema data storage "
          "mysql redis cache record ledger",
    "phone": "phone mobile app user customer topup top-up payment pay wallet client device",
    "building": "bank partner building office branch company merchant provider external biller vendor",
    "k8s": "kubernetes k8s cluster kubelet control plane scheduler orchestrator",
    "shop": "shop store supermarket market grocery warung cashier checkout mall retail minimarket",
    "person": "person people customer user clerk cashier teller staff someone worker driver guest chef waiter "
              "client visitor developer engineer reviewer attacker admin friend relative caller",
    "counter": "counter desk teller clerk cashier window booth register checkout reception station gate "
               "service",
    "queue": "queue line waiting wait crowd customers people backlog requests visitors",
    "pool": "pool connection connections slot slots thread threads worker workers permit permits capacity "
            "limit seats counters",
    "browser": "browser frontend page web website angular ui screen tab component spa user",
    "paper": "document file receipt invoice token config log report contract form letter record paper",
    "cloud": "cloud internet external third-party api partner provider service saas remote network",
    "block": "",
}
# Indonesian words for the same things, so a script written in Indonesian ("voice_language": "id")
# passes the check when its pictures match. Matched the same way as the English words.
KIND_WORDS_ID = {
    "pod": "layanan aplikasi kontainer",
    "server": "layanan aplikasi mesin",
    "lb": "penyeimbang beban gerbang lalu lintas",
    "db": "basis data tabel baris kueri transaksi koneksi indeks data penyimpanan catatan buku besar",
    "phone": "ponsel hp aplikasi pengguna pelanggan nasabah pembayaran bayar dompet saldo isi",
    "building": "bank mitra partner gedung kantor cabang perusahaan pedagang penyedia",
    "k8s": "klaster",
    "shop": "toko warung pasar kasir swalayan minimarket",
    "person": "orang nasabah pelanggan pengguna petugas kasir teller pegawai pengemudi tamu saudara penelepon",
    "counter": "loket meja kasir teller petugas jendela layanan",
    "queue": "antrean antri menunggu tunggu kerumunan nasabah orang",
    "pool": "pool koneksi slot thread pekerja izin kapasitas batas kursi loket",
    "browser": "peramban halaman situs web layar komponen",
    "paper": "dokumen berkas struk faktur tagihan token konfigurasi log laporan kontrak formulir surat catatan kertas",
    "cloud": "awan internet eksternal pihak ketiga mitra penyedia layanan jaringan",
}
for _k, _v in KIND_WORDS_ID.items():
    KIND_WORDS[_k] = (KIND_WORDS.get(_k, "") + " " + _v).strip()
FIXED_LOOK = {"shop", "k8s"}
STOP = set("the a an and or of to in on for with by at from is are be it this that your you new old main "
           "one two three via per not no "
           "dan atau yang di ke dari untuk dengan ini itu ada tidak jadi lalu".split())


def words(text):
    return [w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if len(w) > 2 and w not in STOP]


def stem(w):
    for suf in ("ing", "ies", "es", "ed", "s"):
        if w.endswith(suf) and len(w) - len(suf) >= 3:
            return w[: -len(suf)] + ("y" if suf == "ies" else "")
    return w


def scene_text(sc):
    out = [sc.get("heading", ""), sc.get("kicker", "")]
    out += [c.get("text", "") + " " + c.get("say", "") for c in sc.get("captions", [])]
    for p in sc.get("parts", []):
        t = p.get("type")
        if t == "title":
            out += [ln[0] if isinstance(ln, list) else str(ln) for ln in p.get("lines", [])] + [p.get("sub", "")]
        elif t == "mapping":
            out += [i.get("left", "") + " " + i.get("right", "") for i in p.get("items", [])]
        elif t in ("text", "equation"):
            out.append(p.get("text", "") + " " + p.get("label", ""))
        elif t == "chips":
            out += [i.get("text", "") for i in p.get("items", [])]
    return " ".join(out)


def obj_words(o):
    a = o.get("args", {})
    ws = KIND_WORDS.get(o.get("kind"), "").split()
    for k in ("icon", "logo"):
        if a.get(k):
            ws += a[k].split("/")[-1].replace("-", " ").split()
    if o.get("kind") not in FIXED_LOOK:  # a shop front still looks like a shop whatever its label says
        ws += words(o.get("label", "")) + words(o.get("sub", ""))
    return {stem(w) for w in ws if w not in STOP}


def check(content):
    """Returns (problems, notes). A stage where fewer than half of the objects match what the scene
    says is a problem (the picture is about something else); a single stray object among matching
    ones is only a note."""
    problems, notes = [], []
    topic = {stem(w) for w in words(content.get("topic", ""))}
    for i, sc in enumerate(content["scenes"], 1):
        said = {stem(w) for w in words(scene_text(sc))}
        if i == 1:
            said |= topic
        name = sc.get("heading") or sc.get("chapter", "")
        for p in sc.get("parts", []):
            if p.get("type") != "stage":
                continue
            objs = p.get("objects", [])
            off = [o for o in objs if not (obj_words(o) & said)]
            for o in off:
                what = o["kind"]
                a = o.get("args", {})
                if a.get("icon") or a.get("logo"):
                    what += f" ({a.get('icon') or a.get('logo')})"
                msg = (f"scene {i} '{name}': object '{o.get('id', '?')}' is a {what}"
                       f"{' labelled ' + repr(o['label']) if o.get('label') else ''}, but the scene's heading "
                       f"and captions never talk about it.")
                if len(off) * 2 > len(objs):
                    problems.append(msg + " Draw what the captions describe (see 'Pick visuals from the "
                                          "script' in SCRIPT-FORMAT.md): change its kind/icon/logo, or drop it.")
                else:
                    notes.append(msg + " (note only)")
    return problems, notes


def main():
    content = json.load(open(sys.argv[1]))
    probs, notes = check(content)
    print("\n".join(probs + notes) if probs or notes else "visual fit check: every object matches its scene")
    sys.exit(1 if probs else 0)


if __name__ == "__main__":
    main()
