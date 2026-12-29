# Clearway parking reports server. Build: docker build -t clearway-parking server/
# Run:   docker run -p 8080:8080 -v clearway-data:/data clearway-parking
FROM python:3.12-slim
WORKDIR /app
COPY parking.py .
EXPOSE 8080
CMD ["python3", "parking.py", "--port", "8080", "--db", "/data/parking.db"]
