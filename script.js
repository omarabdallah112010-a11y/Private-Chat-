
"use strict";

/* =================================
   PRIVATE CHAT
   Main Website Interactions
================================= */

// عناصر قائمة التنقل
const menuToggle = document.querySelector(".menu-toggle");
const navLinks = document.querySelector("#nav-links");

// فتح وإغلاق القائمة
if (menuToggle && navLinks) {
  menuToggle.addEventListener("click", () => {
    const isOpen = navLinks.classList.toggle("active");

    menuToggle.setAttribute(
      "aria-expanded",
      String(isOpen)
    );

    menuToggle.setAttribute(
      "aria-label",
      isOpen ? "إغلاق القائمة" : "فتح القائمة"
    );

    menuToggle.textContent = isOpen ? "✕" : "☰";
  });

  // إغلاق القائمة عند الضغط على رابط
  navLinks.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => {
      navLinks.classList.remove("active");

      menuToggle.setAttribute("aria-expanded", "false");
      menuToggle.setAttribute("aria-label", "فتح القائمة");
      menuToggle.textContent = "☰";
    });
  });

  // إغلاق القائمة عند الضغط خارجها
  document.addEventListener("click", (event) => {
    const clickedInsideMenu = navLinks.contains(event.target);
    const clickedToggle = menuToggle.contains(event.target);

    if (!clickedInsideMenu && !clickedToggle) {
      navLinks.classList.remove("active");

      menuToggle.setAttribute("aria-expanded", "false");
      menuToggle.setAttribute("aria-label", "فتح القائمة");
      menuToggle.textContent = "☰";
    }
  });
}

// تحديث سنة حقوق النشر تلقائيًا
const yearElement = document.querySelector("#year");

if (yearElement) {
  yearElement.textContent = new Date().getFullYear();
}

// تسجيل نجاح تحميل JavaScript
console.info("Private Chat website initialized successfully.");
