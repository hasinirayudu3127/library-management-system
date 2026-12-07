# Library Management System

A complete, modern, responsive digital **Library Management System** built with **Flask**, **SQLite**, and a clean **Navy Blue, White, and Light Blue** web interface.

## Features

- **Dashboard**: Real-time summary cards (Total Books, Available Books, Issued Books, Registered Students, Overdue Books), interactive graphical charts (Weekly Circulation Bar Chart & Category Distribution Donut Chart), and Recent Book Issue Activities.
- **Book Management**: Add, view, update, and delete books with Book ID, Title, Author, Category, Publisher, Quantity, live Availability, and search/filtering by ID, title, author, or category.
- **Student Management**: Register, view, update, and delete students with Student ID, Name, Department, Year, Phone Number, and Email, plus search by ID or name.
- **Issue Books**: Select a registered student and an available book, automatically record issue date, set due date (with quick presets), prevent issuing unavailable (`0` stock) books, decrement available quantity atomically, and show instant confirmation notifications & receipts.
- **Return Books**: Search active issued books, process returns, automatically record return date, restore book availability, calculate overdue fines at the default **₹5 per overdue day**, and display return confirmation.
- **Issue History**: Complete searchable & filterable transaction history (`All`, `Issued`, `Overdue`, `Returned`) with student details, book details, issue/due/return dates, fine amounts, transaction status badges, and CSV export.

## Running the Application

```bash
python app.py
```

Then open [http://127.0.0.1:5000](http://127.0.0.1:5000) in your browser.

## Running Automated Tests

```bash
python -m unittest discover -s tests -v
```
