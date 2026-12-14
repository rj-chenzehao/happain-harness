# Happain FastAPI 后端

[English](README.md) | 中文

## 本地启动

安装 uv 和 Python 3.13，然后从仓库根目录运行以下命令。`uv sync` 会在 `backend/.venv` 创建虚拟环境并安装锁定的依赖。

```powershell
cd backend
uv sync --locked
uv run uvicorn main:app --host 127.0.0.1 --port 8000
```

保持服务运行，在另一个终端检查健康接口。响应状态为 HTTP 200，响应体为 `{"status":"ok"}`。

```powershell
curl.exe -i http://127.0.0.1:8000/health
```

打开 [Swagger UI](http://127.0.0.1:8000/docs) 查看和试用接口。
