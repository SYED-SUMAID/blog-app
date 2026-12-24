# Iteration 3 — Backend Features

## Overview

The third iteration focused on implementing the main backend functionality and connecting application features with the database.

## What We Did

- Implemented user registration and login.
- Added password hashing using Bcrypt.
- Implemented JWT-based authentication.
- Created protected API endpoints.
- Added user profile functionality.
- Implemented image upload functionality for posts.
- Added caption support for uploaded images.
- Implemented like and unlike functionality.
- Added comment functionality.
- Implemented follow and unfollow functionality.
- Connected frontend requests with backend APIs.

## Image Storage

Uploaded images were stored in persistent backend storage.

PostgreSQL was used to store image paths and related post information rather than storing the actual image files.

## Result

The main backend features were implemented and connected to PostgreSQL.

Users could authenticate, create posts and interact with other users through likes, comments and follows.