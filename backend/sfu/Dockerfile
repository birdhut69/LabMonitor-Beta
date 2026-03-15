FROM node:20-bullseye

WORKDIR /usr/src/app

# Install build deps for mediasoup
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential pkg-config cmake python3 python3-dev \
    libssl-dev libsrtp2-dev libavcodec-dev libavformat-dev libavutil-dev libudev-dev \
    ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm ci --production

COPY . ./

EXPOSE 4002
# RTP UDP ports
EXPOSE 10000-10100/udp

CMD ["node", "server.js"]
