FROM docker:cli AS cli
FROM python:3.12-alpine
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=cli /usr/local/libexec/docker/cli-plugins/ /usr/local/libexec/docker/cli-plugins/
WORKDIR /app
RUN pip install --no-cache-dir Flask==3.1.2 gunicorn==23.0.0 docker==7.1.0 PyYAML==6.0.2
COPY . .
EXPOSE 8090
CMD ["gunicorn","--workers","1","--threads","4","--timeout","360","--bind","0.0.0.0:8090","app:app"]
