# Sniptwit

Cari akun X baru yang bio-nya cocok dengan kata kunci chain agent yang aktif (Elysium / Robinhood / BNB), tampil live di dashboard web.

## Jalankan

1. Salin `.env.example` ke `.env`, isi `X_BEARER_TOKEN` (pakai persis seperti dari developer portal, termasuk `%2B`/`%3D`).
2. `npm start`
3. Buka http://localhost:3000

Tidak perlu `npm install`, cukup Node 21.7+.

## Cara kerja

- Tidak ada pemantauan follower. Yang dipantau hanya bio, dan hanya untuk chain agent yang aktif: Elysium → `BIO_KEYWORDS`, Robinhood → `BIO_KEYWORDS_PONS`, BNB → `BIO_KEYWORDS_FLAP`. Ganti chain = ganti kata kunci yang di-scan.
- Kandidat baru langsung dikirim ke dashboard (SSE), ada notifikasi browser dan suara.
- Akun yang umurnya di bawah `NEW_ACCOUNT_DAYS` hari diberi badge **AKUN BARU**, dan bisa difilter.
- Kolom **bio** mencari akun baru di seluruh X (bukan cuma follower) yang bio-nya mengandung `BIO_KEYWORDS` (default `enter_elysium`, `elysium`), lewat pencarian user dan penulis tweet terbaru yang menyebut kata itu. Scan tiap `BIO_SCAN_SECONDS` detik, hasilnya di `data/elysium_bio.json`. Kata kunci bisa ditambah / dihapus langsung di kolom **Kandidat agent** (disimpan per chain di `data/settings.json`, menggantikan nilai `.env`).

## Wallet web

- Server membuat dan memegang wallet sendiri. Private key ada di `data/wallets.json`, jadi **backup file ini**.
- Launch, claim, dan Change wallet ditandatangani otomatis oleh server, tanpa MetaMask atau popup.
- Isi saldo dengan mengirim HYPE (chain Elysium), ETH (Robinhood Chain) dan BNB (BNB Smart Chain) ke alamat di tombol wallet kanan atas.
- **Change wallet** (menu wallet atau halaman `/claim`): server membuat wallet baru, claim semua fee, lalu memindahkan semua HYPE dan ETH ke wallet baru. Wallet lama tidak dihapus dari `wallets.json`.
- Server hanya menerima koneksi dari komputer ini (127.0.0.1). Jangan dibuka ke internet.

## BNB (Flap)

- Chain ketiga untuk launch: BNB Smart Chain lewat [Flap](https://docs.flap.sh/en/flap/v2/developers) (`Portal.newTokenV6`, tax token V3, alamat token berakhiran `7777`).
- Tax buy & sell sama (1–10%, default 3%, diatur di ⚙️ agent atau form launch). `beneficiary` = wallet yang launch dan `mktBps` = 100%, jadi seluruh tax (setelah fee protokol Flap) masuk ke wallet itu sebagai BNB.
- Flap mengirim tax otomatis. Tax yang masih tertahan di TaxProcessor bisa dikirim sekarang lewat halaman Claim (`dispatch()`), dan ikut dikirim saat rotasi / sapu wallet.
- Agent: pilih chain 🟡 BNB di panel agent. Alurnya sama: cek akun → launch → sell → rotasi lewat Solana. Kandidat dari bio berisi `BIO_KEYWORDS_FLAP`.
- Jual otomatis lewat Portal Flap selama token masih di bonding curve. Setelah migrasi ke PancakeSwap, jual lewat situs Flap.
