<div align="center">

# ProjectAppmaker

### Instant Cross-Platform Desktop Packaging for Modern Web Projects

An automated, self-contained ZIP-to-Desktop builder that seamlessly converts web project archives into standalone native executables for **Linux (`.AppImage`)**, **Windows (`.exe`)**, and **macOS (`.dmg`)**.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7+-blue?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)](https://vitejs.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-38B2AC?logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![Electron](https://img.shields.io/badge/Electron-45.8+-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Platform](https://img.shields.io/badge/Platform-Linux%20%7C%20Windows%20%7C%20macOS-lightgrey)]()

[Quick Start](#-quick-start) • [Screenshots](#-screenshots) • [Key Features](#-key-features) • [How It Works](#-how-it-works)

---

</div>

## 📸 Screenshots

<div align="center">

### 1. Hardware Detection & Automated Binary Bootstrapper
*Pre-flight diagnostic screen verifying CPU architecture, memory, and required toolchains prior to entering the workspace.*

<img width="800" alt="Hardware Check & Automatic Bootstrapper" src="https://github.com/user-attachments/assets/9f1691a7-2d38-4179-96e7-f99eb9595ead" />

<br/><br/>

### 2. Main Builder Workspace & Automated Inspection
*Upload archives with drag-and-drop, configure target app metadata, and preview multi-format icon generation.*

<img width="1000" alt="Project Archive & Icon Configuration" src="https://github.com/user-attachments/assets/20edda5b-8d66-4f3b-bc59-3fa827e31b82" />

<br/><br/>

### 3. Native Compilation & Real-Time Build Streams
*Live ndjson build progress tracker showing step statuses, interactive terminal logs, and one-click executable downloads.*

<img width="1000" alt="Build Pipeline & Streaming Output" src="https://github.com/user-attachments/assets/f3a71b3e-7c87-48eb-9754-ecf269891071" />

<br/><br/>

### 4. Developer Settings & Theming Suite
*Configure server launch ports, toggle light/dark modes, and select from 20 curated accent palettes with live component previews.*

<img width="1000" alt="Settings & Appearance Customization" src="https://github.com/user-attachments/assets/4aa9b71b-332c-44a6-a87e-afe600ef3855" />

<br/><br/>

### 5. Deliverables & Standalone Source Explorer
*Inspect generated wrapper scripts, main/preload process code, and Docker build configurations.*

<img width="1000" alt="Source Files & Deliverables Inspector" src="https://github.com/user-attachments/assets/163bf792-d787-4b12-8c68-d4b8174fa2e2" />

</div>

---

## 🚀 Key Features

- **⚡ Instant Project Ingestion & Deep Inspection**: Drag and drop any web project `.zip` archive. ProjectAppmaker immediately unpacks single nested root directories, identifies build configurations (Vite, React, TypeScript, Next.js, HTML5), auto-patches base URLs for file protocol compatibility, and strips bloat like `node_modules` safely.
- **🎨 Multi-Format Icon & Branding Engine**: Upload a single standard image (PNG, JPG, or JPEG) and instantly generate an entire production-ready icon suite—including 512×512 PNG, Windows `.ico`, Apple `.icns`, and 7 Linux freedesktop icon sizes (16×16 to 512×512).
- **🛠️ Resilient Native Compilation Pipelines**: Builds standalone executables using Electron or Tauri v2 toolchains. Features live NDJSON streaming logs, process sandboxing, and intelligent lock handling against Windows Defender/antivirus interference during compilation.
- **💾 Dual Distribution Channels**: 
  - **Local Save**: One-click direct save to your host's `Downloads` folder with automatic permissions (+x on Linux `.AppImage`, Mark-of-the-Web unblocking on Windows `.exe`, and Gatekeeper quarantine clearing on macOS `.dmg`).
  - **Browser Download**: Resilient HTTP Range request streaming with verified content lengths.
- **🎨 Immersive Workspace Customization**: Customize your development environment with 20 accent presets (featuring the signature **Forest** theme), dark/light/system color modes, interface density controls, and customizable TCP launch ports with persistent configuration.
- **📦 Transparent Standalone Deliverables**: Explore all generated files directly in the built-in code viewer or download the entire self-contained desktop project bundle for offline distribution or CI/CD pipelines.

---

## 🏗️ Architecture & Technology Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend Framework** | React 19, TypeScript |
| **Styling & UI Tokens** | Tailwind CSS v4, Lucide Icons, Custom CSS Theme Variables |
| **Backend & APIs** | Node.js, Express, Multer, JSZip, TSX |
| **Desktop Toolchains** | Electron 45.8+, Electron-Builder, Tauri CLI v2 |
| **Image Processing** | Pure-JS cross-platform PNG, JPEG, ICO, ICNS generation (`pngjs`, `jpeg-js`, `png2icons`) |

---

## 📄 License

Distributed under the **MIT License**. See `LICENSE` for more information.
