# BPN Blora — NLP & ArcGIS Helper

Aplikasi web lokal pendamping **ArcGIS Desktop (ArcMap)** untuk percepatan pembersihan dan pelacakan bidang tanah berkas lama (**KW4, KW5, dan KW6**) pada sistem proyeksi resmi **DGN95 / Indonesia TM-3° Zona 49.2 (EPSG:23836)** di wilayah kerja Kantor Pertanahan Kabupaten Blora.

## Fitur Utama

- **Kalkulator Proyeksi & Grid NLP Presisi (`EPSG:23836`):** Konversi analitik dua arah WGS84 ↔ TM-3° Zona 49.2 tanpa dependensi eksternal, menghasilkan nilai *Go To XY* (`Meters`), Nomor Lembar Peta (NLP) skala `1:10.000`, `1:2.500`, `1:1.000`, `1:500`, serta matriks tetangga `3×3`.
- **Pembaca Peta Desa Lokal (`SHP + DBF + Join XLS`):** Memproses `PersilUnduh.shp`, `.dbf`, dan tabel Excel `Kualitas Data / DetailKW (.xls/.xlsx)` 100% di memori browser (tanpa unggah ke server luar), lengkap dengan normalisasi ejaan lama Indonesia/Jawa (`dj↔j`, `oe↔u`, `tj↔c`, `f↔p`, `y↔i`).
- **Pelacak Spasial Berkas KW4/KW5/KW6:**
  - Pelacak deret nomor urut NIB terdekat (`±20 nomor`) untuk memetakan hamparan pengukuran.
  - Tabel Batas Tetangga Surat Ukur (4 arah mata angin + triangulasi klaster pertemuan tetangga).
  - Filter poligon kandidat berdasarkan luas (`m² ±%`), pencocokan bentuk sketsa Gambar Ukur (*64-point Procrustes shape matching*), dan *transparent ink overlay* di atas peta satelit.
- **Lapisan Peta Satelit, Jalan, Sungai, & Rel PJKA:** Citra satelit Esri World Imagery dilengkapi layer referensi Jalan, Sungai, dan jalur Rel Kereta Api.
- **Generator Query SQL ArcMap:** Menghasilkan ekspresi siap tempel untuk *Select by Attributes* (mendukung kolom Shapefile murni maupun tabel *Join* Excel), ditambah manajemen **Kamus Blok Lokal** dan **Rekap Berkas Pending** (ekspor CSV UTF-8 BOM untuk Microsoft Excel).

## Arsitektur Direktori

```text
├── index.html                  # Antarmuka utama aplikasi
├── css/
│   └── app.css                 # Sistem desain Studio Bento
├── vendor/
│   ├── leaflet/                # Leaflet 1.9.4 lokal (offline-ready)
│   └── xlsx/                   # SheetJS lokal (pembaca .xls/.xlsx offline)
└── src/
    ├── main.js                 # Bootstrap & wiring antar modul
    ├── core/                   # Logika murni (0 DOM, 0 side-effects)
    │   ├── projection.js       # Rumus Transverse Mercator EPSG:23836
    │   ├── nlp.js              # Algoritma NLP BPN 4 skala & matriks 3x3
    │   ├── shapefileParser.js  # Parser biner ESRI .shp & dBASE .dbf
    │   ├── parcelIndex.js      # Mesin auto-join SHP+XLS & detektif luas/NIB
    │   ├── neighborMatcher.js  # Triangulasi klaster batas tetangga SU
    │   ├── shapeMatcher.js     # Pencocokan geometri bentuk Gambar Ukur
    │   ├── phoneticSearch.js   # Normalisasi ejaan lama & variasi nama
    │   ├── baseNetworkService.js # Layanan garis sungai & rel dengan cache lokal
    │   ├── coordParser.js      # Parser koordinat Google Maps / DMS / URL
    │   └── queryBuilder.js     # Generator SQL Select by Attributes ArcMap
    ├── data/                   # Penyimpanan lokal & serialisasi CSV/JSON
    │   ├── seedData.js
    │   ├── storage.js
    │   └── io.js
    └── ui/                     # Controller tampilan & peta interaktif
        ├── mapView.js
        ├── calculatorView.js
        ├── parcelLayerView.js
        ├── neighborTableView.js
        ├── sketchMatcherView.js
        ├── dictionaryView.js
        ├── pendingView.js
        ├── settingsModal.js
        └── clipboard.js
```

## Cara Menjalankan secara Lokal

1. Letakkan folder proyek di dalam direktori server web lokal (misalnya `c:\laragon\www\bot bpn` pada **Laragon**, atau jalankan server statis apa pun seperti `npx serve .` / `python -m http.server 8080`).
2. Buka di browser melalui `http://localhost/bot%20bpn/` (atau port server lokal yang digunakan).
3. Seluruh pemrosesan berkas `.shp`, `.dbf`, `.xls`, dan foto Gambar Ukur berjalan sepenuhnya di sisi klien (*client-side memory*) demi menjaga kerahasiaan dokumen pertanahan.

---

## Hak Cipta

&copy; 2026 **Kang_MUS**. All rights reserved.

