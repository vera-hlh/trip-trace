/**
 * App.tsx
 * 根组件：主布局 + 状态驱动的页面切换
 * （不使用 URL 路由，因为 Electron 生产模式用 loadFile，路径不稳定）
 */
import Layout from "@/components/Layout";
import { useAppStore } from "@/store/appStore";

import HomePage from "@/pages/HomePage";
import FolderSetup from "@/pages/FolderSetup";
import ScanPage from "@/pages/ScanPage";
import TripRebuilderPage from "@/pages/TripRebuilderPage";
import ArchivePage from "@/pages/ArchivePage";
import MapPage from "@/pages/MapPage";
import MyTripsPage from "@/pages/MyTripsPage";
import HistoryPage from "@/pages/HistoryPage";

function PageRouter() {
  const { currentPage } = useAppStore();

  switch (currentPage) {
    case "home":         return <HomePage />;
    case "folder-setup": return <FolderSetup />;
    case "scan":         return <ScanPage />;
    case "rebuilder":    return <TripRebuilderPage />;
    case "archive":      return <ArchivePage />;
    case "map":          return <MapPage />;
    case "my-trips":     return <MyTripsPage />;
    case "history":      return <HistoryPage />;
    default:             return <HomePage />;
  }
}

function App() {
  const isMapExport = new URLSearchParams(window.location.search).get("mapExport") === "1";
  if (isMapExport) return <MapPage />;
  return (
    <Layout>
      <PageRouter />
    </Layout>
  );
}

export default App;
