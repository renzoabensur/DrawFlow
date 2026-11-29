FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 DRAWFLOW_DATA_DIR=/data DRAWFLOW_PORT=8766
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --create-home drawflow && mkdir /data && chown drawflow:drawflow /data
COPY drawflow drawflow
COPY web web
USER drawflow
VOLUME ["/data"]
EXPOSE 8766
CMD ["python", "-m", "drawflow", "--host", "0.0.0.0"]
