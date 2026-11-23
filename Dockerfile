FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

RUN mkdir -p data output

# Inside the container the server must listen on all interfaces (requests come
# from the Docker bridge, not loopback); docker-compose publishes the port on
# the HOST's 127.0.0.1 only, so the tester is still unreachable from the LAN.
# DEAPI_TESTER_IN_DOCKER=1: the middleware then skips its peer-address check
# (every request arrives from the bridge gateway); Host checks still apply.
ENV DEAPI_TESTER_IN_DOCKER=1

EXPOSE 3000

CMD ["npx", "next", "dev", "-H", "0.0.0.0", "-p", "3000"]
