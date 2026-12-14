# Panel del CRM (Angular 22). Se sirve estático; la API va aparte.
# Node 24 LTS: Angular 22 exige como mínimo v22.22.3.
FROM node:24-alpine AS build
WORKDIR /app
# El panel importa el modelo y los validadores compartidos desde
# "@bizzgrowth-crm/contratos" (tsconfig paths -> ../contratos/src), así que el paquete
# tiene que estar presente en la misma ruta relativa al compilar.
COPY contratos /contratos
COPY frontend-crm/package*.json ./
RUN npm ci
COPY frontend-crm/ ./
RUN npm run build:prod

FROM nginx:1.27-alpine
COPY --from=build /app/dist/crm-negocio/browser /usr/share/nginx/html
COPY frontend-crm/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
