# 手机联机部署教程（安卓手机 · Render 免费云服务器）

本包是**平铺结构**：所有文件都在同一层，方便手机一次性上传。

## 一、上传到 GitHub

1. 浏览器打开 `github.com` 并登录，新建一个 **Public** 仓库，名字填 `card-battle`，不要勾选 Add README。
2. 进入仓库，点蓝色字 **“uploading an existing file”**。
3. 点 **choose your files**，把解压出来的**全部文件**选中上传（`index.js`、`engine.js`、`data.js`、`rng.js`、`index.html`、5 张 `.webp` 图片、`package.json`、`render.yaml` 等，全部在同一层，不要套文件夹）。
4. 拉到底部，点绿色 **Commit changes**。

## 二、部署到 Render

1. 打开 [render.com](https://render.com)，用 GitHub 登录。
2. **New + → Web Service**，选择刚才的 `card-battle` 仓库。
3. 配置（`render.yaml` 已自动带好，确认即可）：
   - Build Command：`npm install`
   - Start Command：`npm start`
   - Health Check Path：`/healthz`
   - 套餐选 **Free**。
4. 点 **Create Web Service**，等 1–3 分钟，状态 **Live** 即成功。

## 三、手机联机

- 把 Render 给的公网网址（形如 `https://card-battle.onrender.com`）发到群里。
- 三人用手机浏览器**直接打开**，输入称号入场，满 3 人自动开局。
- 不要在微信内置浏览器打开，用系统浏览器/Chrome。

## 备注

- 免费套餐闲置会休眠，首次打开需等半分钟左右。
- 单房间：一局打完自动开新局。
- 自检：访问 `https://你的网址/healthz`，返回 `ok` 即正常。
