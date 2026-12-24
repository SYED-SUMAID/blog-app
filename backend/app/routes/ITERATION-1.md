# Iteration 1 — Project Foundation

## Overview

The first iteration focused on setting up the basic structure of InstaSphere and preparing the application for development.

## What We Did

- Created the initial project structure.
- Set up the frontend using HTML, CSS and JavaScript.
- Created the backend using FastAPI.
- Configured PostgreSQL as the primary database.
- Connected the backend with PostgreSQL using SQLModel.
- Created Dockerfiles for the application services.
- Configured Docker Compose to run the frontend, backend and database.
- Added basic API endpoints for application health checks.

## Architecture

The application was divided into three main services:

- Frontend — User interface served through Nginx.
- Backend — FastAPI application handling requests.
- Database — PostgreSQL for storing application data.

## Result

The basic three-tier architecture was established. All three services could run through Docker Compose, providing a foundation for the next development stage.