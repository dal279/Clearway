# Clearway Truck GPS server: HERE key server + parking reports. Build: docker build -t clearway-server server/
# Run:   docker run -p 8080:8080 -e HERE_API_KEY=... -v clearway-data:/data clearway-server
FROM python:3.12-slim
WORKDIR /app
COPY parking.py here_proxy.py app.py ./
ENV PARKING_DB=/data/parking.db PORT=8080
EXPOSE 8080
CMD ["python3", "app.py"]
