# 🌿 PURE ROOTS
### Natural Skincare E-Commerce Website

PURE ROOTS is a nature-inspired skincare e-commerce website designed to provide a simple and user-friendly online shopping experience.

## ✨ Features

- Attractive and responsive homepage
- Skincare product listings
- Product information and descriptions
- Shopping cart
- Wishlist
- User login with email OTP verification
- Skin guide and ingredient information
- Clean and user-friendly interface

## 🛠️ Technologies Used

- HTML5
- CSS3
- JavaScript
- Node.js
- Express.js
- Resend for email OTP delivery

## 🚀 How to Run the Project

### 1. Clone the repository

```bash
git clone YOUR_GITHUB_REPOSITORY_URL
```

### 2. Open the project folder

```bash
cd YOUR_PROJECT_FOLDER
```

### 3. Install dependencies

```bash
npm install
```

### 4. Configure environment variables

Create a `.env` file in the root directory and add your own credentials:

```env
SESSION_SECRET=your_session_secret
RESEND_API_KEY=your_resend_api_key
RESEND_FROM=your_verified_sender
```

Never share or upload your actual secret values.

### 5. Start the backend

```bash
npm run start:backend
```

### 6. Start the frontend

Open another terminal and run:

```bash
python3 -m http.server 8000
```

Open the forwarded port 8000 in your browser.

## 🔒 Security

- Environment variables are used for private credentials.
- `.env` is excluded from Git using `.gitignore`.
- API keys and secrets should never be committed to GitHub.

## 📌 Project Status

The PURE ROOTS website has been developed with product browsing, shopping features, and email OTP authentication.

## 📄 License

Created for educational and portfolio purposes.

