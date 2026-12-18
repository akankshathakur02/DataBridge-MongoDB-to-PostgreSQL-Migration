FROM node:22.13.0-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN npm ci --workspace=@databridge/web --ignore-scripts

COPY apps/web ./apps/web
ARG VITE_API_BASE_URL=http://localhost:4000
ARG VITE_OPERATOR_TOKEN=dev-operator-token-change-me
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
ENV VITE_OPERATOR_TOKEN=$VITE_OPERATOR_TOKEN
RUN npm run build --workspace=@databridge/web

FROM nginx:1.27.3-alpine
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
