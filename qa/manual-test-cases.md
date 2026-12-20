# TaskForge — Manual Test Cases (QA)

**Tester:** Alfaj Hussain (`@al-faj`)
**Environment:** Live Demo (`https://taskforge-frontend-695y.onrender.com`)
**Date:** December 2026

## 1. Authentication & Workspace Access

| TC ID | Module | Test Scenario | Preconditions | Test Steps | Expected Result | Status |
| --- | --- | --- | --- | --- | --- | --- |
| TC-01 | Login | Valid user login | Registered & verified account | 1. Open `/login`<br>2. Enter valid email & password<br>3. Click Login | User logs in and redirects to Dashboard | Pass |
| TC-02 | Login | Invalid password check | Registered account | 1. Open `/login`<br>2. Enter valid email & wrong password<br>3. Click Login | Proper error message shown; access denied | Pass |
| TC-03 | Session | Logout functionality | User logged in | 1. Click profile/logout icon | Session cleared and redirected to `/login` | Pass |

## 2. Project Management

| TC ID | Module | Test Scenario | Preconditions | Test Steps | Expected Result | Status |
| --- | --- | --- | --- | --- | --- | --- |
| TC-04 | Projects | Create new project | User logged in | 1. Go to `/projects`<br>2. Click `+ New project`<br>3. Enter project name & description<br>4. Submit | Success toast `"Project created successfully."` appears; count increments | Pass |
| TC-05 | Projects | Search projects | At least 1 project exists | 1. Type project name in `Search projects...` | Matching project is filtered in the list | Pending |
| TC-06 | Projects | Filter by status | Active/Archived projects exist | 1. Change `Status` dropdown to Active / Archived | Only projects matching selected status appear | Pass |

## 3. Tasks & Collaboration

| TC ID | Module | Test Scenario | Preconditions | Test Steps | Expected Result | Status |
| --- | --- | --- | --- | --- | --- | --- |
| TC-07 | Tasks | Create & view task | Active project exists | 1. Open project / Tasks<br>2. Create task with title, priority & due date | Task appears in List & Kanban views | Pass |
| TC-08 | Collaboration | Project discussion message | User in project team | 1. Open Discussions<br>2. Post a message or reply | Message appears immediately for team members | Pending |
| TC-09 | UI | Dark/Light mode toggle | User logged in | 1. Click theme toggle icon in top bar | Theme switches cleanly without breaking text contrast | Pass |
