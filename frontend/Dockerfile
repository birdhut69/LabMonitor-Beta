# Multi-stage build: build the Vite React app and serve with nginx
FROM node:20-alpine AS build
WORKDIR /app
# Install build deps
COPY package.json package-lock.json ./
RUN npm ci --silent
COPY . .
RUN npm run build

# Production image
FROM nginx:alpine
# Remove default nginx content
RUN rm -rf /usr/share/nginx/html/*
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
