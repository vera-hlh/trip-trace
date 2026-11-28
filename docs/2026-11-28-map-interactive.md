# 交互式行程地图（方案 B）实现记录

**日期**：2026-11-28  
**范围**：地图页从 Folium iframe 改为 React + Leaflet / 高德 JS API；支持「原图 / 手绘」两种风格。  
**不包含**：M6 海报（仍为占位）。

---

## 1. 页面

- 顶部：
  - `高德 / OSM` 提供商切换；
  - `原图 / 手绘` 风格切换；
  - 刷新地图、打开归档目录、返回归档。
- 地图：
  - 按景区/城市聚合站点，编号显示；
  - 站点间路线；
  - 点击站点，右侧照片栏加载该景区照片；
  - 点击缩略图用系统程序打开原图。
- 图例：
  - 驾车路线；
  - 长途/航班（虚线弧线）；
  - 路线估算（无法路由时的虚线）。

---

## 2. 接口

### `GET /api/map/config`

返回本机高德 JS API 配置：

```json
{
  "success": true,
  "data": {
    "gaode_js_key": "...",
    "gaode_security_code": "..."
  }
}
```

仅本机请求；不写入日志、不提交 Git。

### `GET /api/map/data?folder_path=...`

返回：

```json
{
  "stops": [
    {
      "id": "s0",
      "name": "三峡大坝旅游区",
      "city": "宜昌市",
      "area_name": "三峡大坝旅游区",
      "lat": 30.83,
      "lon": 111.01,
      "count": 6,
      "start_date": "2026-02-11T10:00:00",
      "end_date": "2026-02-11T10:05:00"
    }
  ],
  "legs": [
    {
      "from": "s0",
      "to": "s1",
      "mode": "drive",
      "distance_km": 54.2,
      "points": [[30.83, 111.01], [30.79, 111.16]]
    }
  ],
  "bounds": {}
}
```

路线规则：

- 站点按最早拍摄时间排序；
- 相邻站点距离 > 300 km：`mode=long`，二次贝塞尔弧线；
- 境外：`mode=estimated`，弧线；
- 国内短途：高德驾车路线（Web 服务 Key），`mode=drive`；
- 高德失败/配额不足：`mode=estimated`，弧线；
- 路线缓存于进程内，刷新地图不重复扣配额。

坐标：

- 接口统一返回 **WGS-84**；
- 高德渲染前前端转换为 GCJ-02；
- OSM 直接使用 WGS-84。

### `GET /api/map/photos?area=...&city=...`

按景区优先、城市兜底加载照片；返回真实总数和最多 60 张文件。

---

## 3. 前端实现

- `frontend/src/components/map/TripMap.tsx`
  - OSM：Leaflet + `tile.openstreetmap.org`；
  - 高德：动态加载 `webapi.amap.com/loader.js`，使用 JS API Key + 安全密钥；
  - 路线、站点、点击回调。
- `frontend/src/pages/MapPage.tsx`
  - 数据加载、提供商/风格切换、照片侧栏。
- `frontend/src/index.css`
  - `.map-hand` 纸张纹理、低饱和滤镜、手绘站点样式。

风格：

| 风格 | 底图 | 路线/标记 |
|---|---|---|
| 原图 | 高德 normal / OSM 标准 | 蓝色实线，红色数字标记 |
| 手绘 | 高德 whitesmoke / OSM 降饱和 + 纸纹 | 棕色粗线，手绘印章标记，手写体标签 |

---

## 4. 配置

`.env`（本机，不提交）：

```env
# 逆地理编码 / 驾车路线：Web 服务
TRIPRACE_GAODE_API_KEY=...

# 地图瓦片/JS SDK：Web 端（JS API）
TRIPRACE_GAODE_JS_KEY=...
TRIPRACE_GAODE_JS_SECURITY_CODE=...
```

没有 JS Key 时前端自动回退 OSM。

---

## 5. 已知问题

- 路线按景区/城市站点生成，不是逐张照片轨迹；
- 长途/航班用弧线，不是真实航线；
- 高德路线失败会自动降级为“估算”，不会阻塞页面；
- 高德路线有 QPS/配额，首次加载较慢，后续命中进程缓存；
- 地图页目前不支持拖拽调整站点顺序/编辑路线；
- **M6 海报仍未实现**，我的旅迹里仍是占位；
- 高德 JS API 需要联网；Electron 打包后同一套网络请求。

---

## 6. 验证

- 后端测试：168 passed；
- 前端 `tsc` / renderer build / Electron build 通过；
- 静态风格对比图：`docs/assets/map-style-comparison/map-style-comparison.png`。
