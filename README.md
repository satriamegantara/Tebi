# Website Simulasi UGV SRB-FeOB

**PKM-KC:** Sistem Bioremediasi Berbasis Bakteri SRB-FeOB Terintegrasi UGV dan IoT untuk Reklamasi Lahan Tambang Berkelanjutan (PKM Rektor Cup V 2026 — Universitas Jenderal Soedirman).

## Struktur Proyek

```text
/
├─ index.html          # Halaman 1: Showcase 3D auto-rotate, spesifikasi, CTA ke simulasi
├─ simulasi.html       # Halaman 2: Simulasi 3D interaktif gerak diferensial
├─ unduhan.html        # Halaman 3: Pratinjau dan unduhan poster PDF
├─ css/
│  └─ style.css        # Tema Industrial Field Tech (gelap, hijau, oranye, strip hazard)
├─ js/
│  ├─ vendor/three/    # Salinan lokal Three.js + addons + decoder Draco (offline-ready)
│  ├─ loader.js        # Pemuat GLB/glTF + Draco + normalisasi pivot roda + fallback
│  ├─ showcase.js      # Scene showcase 3D & jeda auto-rotate saat disentuh
│  ├─ simulation.js    # Scene simulasi, terrain, kamera follow/orbit, pembatas area
│  ├─ controls.js      # Input keyboard (WASD/Panah) & tombol sentuh on-screen
│  └─ vehicle.js       # Kinematika diferensial (skid-steer) 2 motor DC
└─ assets/
   ├─ ugv.glb          # Model 3D CAD UGV (glTF Binary)
   ├─ poster/
   │  └─ poster-ugv-srb-feob.pdf
   └─ images/
      ├─ unsoed.webp
      ├─ pkmcu.webp
      └─ isometrik.webp
```

## Model 3D CAD

Model 3D CAD UGV dimuat dari `assets/ugv.glb`. Baik grup roda standar (`wheel_FL`, `wheel_FR`, `wheel_RL`, `wheel_RR`) maupun komponen terpisah (`Tire`, `Rim`, `Nuts`) serta orientasi sumbu dinormalisasi otomatis oleh `js/loader.js`.

## Menjalankan Secara Lokal

```bash
npx serve .
```

## Deploy ke Vercel

Proyek ini berupa static site murni tanpa build command. Hubungkan repositori GitHub ke Vercel dan deploy langsung dari root folder (`/`).
