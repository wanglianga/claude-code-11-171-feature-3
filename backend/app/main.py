"""FastAPI 入口。前端由容器内静态构建产物托管，开发期可用 Vite 代理。"""
import os
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

from .database import Base, engine
from .routers import communities, posts, moderation, misc, messages

Base.metadata.create_all(bind=engine)

app = FastAPI(
    title="兴趣社区讨论与跨社区分享 API",
    version="1.0.0",
    description="共享稿成稿关系：一份作者正文、逐区审批、分区讨论与严格跨区隔离。",
)

app.add_middleware(
    CORSMiddleware,
    # 只放行本站自身来源；不再用通配来源放开凭证型接口
    allow_origins=["http://localhost:8000", "http://127.0.0.1:8000",
                   "http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)

app.include_router(communities.router, prefix="/api", tags=["社区与成员"])
app.include_router(posts.router, prefix="/api", tags=["共享稿与审核"])
app.include_router(moderation.router, prefix="/api", tags=["回复与举报"])
app.include_router(misc.router, prefix="/api", tags=["搜索/通知/审计"])
app.include_router(messages.router, prefix="/api", tags=["私信附件"])
app.include_router(messages.pages_router, prefix="/attachments", tags=["附件附页"])


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    return JSONResponse(status_code=500,
                        content={"detail": f"服务器内部错误：{exc.__class__.__name__}: {exc}"})


# 生产容器：托管前端构建产物（目录不存在时跳过，便于纯后端开发）
_static_dir = os.environ.get("STATIC_DIR", "/app/frontend/dist")
if os.path.isdir(_static_dir):
    app.mount("/assets", StaticFiles(directory=os.path.join(_static_dir, "assets")),
              name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str):
        from fastapi.responses import FileResponse
        index = os.path.join(_static_dir, "index.html")
        if full_path.startswith("api/"):
            return JSONResponse(status_code=404, content={"detail": "not found"})
        # 受控样本与附件附页：存在真实文件时直接返回，不落入 SPA 回退
        candidate = os.path.join(_static_dir, full_path)
        if (full_path.startswith("sample/") or full_path.startswith("attachments/")) \
                and os.path.isfile(candidate) and ".." not in full_path:
            return FileResponse(candidate)
        return FileResponse(index)
