
/* =====================================
   Private Chat - Main Script
   Shared functionality
===================================== */

document.addEventListener("DOMContentLoaded", () => {
    // Automatically update the footer year.
    const yearElement = document.querySelector("#year");

    if (yearElement) {
        yearElement.textContent = new Date().getFullYear();
    }

    // Add a class when JavaScript is available.
    document.documentElement.classList.add("js-enabled");
});
