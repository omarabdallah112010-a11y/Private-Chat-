
/* =================================
   PRIVATE CHAT - MAIN JAVASCRIPT
   ================================= */

document.addEventListener("DOMContentLoaded", () => {
    // Mobile navigation
    const menuToggle = document.querySelector("#menu-toggle");
    const navMenu = document.querySelector("#nav-menu");

    if (menuToggle && navMenu) {
        menuToggle.addEventListener("click", () => {
            const isOpen = navMenu.classList.toggle("active");
            menuToggle.setAttribute("aria-expanded", String(isOpen));
        });
    }

    // Theme switching
    const themeToggle = document.querySelector("#theme-toggle");
    const savedTheme = localStorage.getItem("private-chat-theme");

    if (savedTheme === "dark" || savedTheme === "light") {
        document.body.dataset.theme = savedTheme;
    }

    function updateThemeButton() {
        if (!themeToggle) return;

        const isDark = document.body.dataset.theme === "dark";

        themeToggle.setAttribute("aria-pressed", String(isDark));
        themeToggle.setAttribute(
            "aria-label",
            isDark ? "تفعيل الوضع النهاري" : "تفعيل الوضع الليلي"
        );
        themeToggle.textContent = isDark ? "☀️" : "🌙";
    }

    updateThemeButton();

    if (themeToggle) {
        themeToggle.addEventListener("click", () => {
            const currentTheme = document.body.dataset.theme;
            const newTheme = currentTheme === "dark" ? "light" : "dark";

            document.body.dataset.theme = newTheme;
            localStorage.setItem("private-chat-theme", newTheme);

            updateThemeButton();
        });
    }

    // Automatic footer year
    const yearElement = document.querySelector("#year");

    if (yearElement) {
        yearElement.textContent = new Date().getFullYear();
    }

    // Close mobile menu after selecting a link
    document.querySelectorAll("#nav-menu a").forEach(link => {
        link.addEventListener("click", () => {
            navMenu?.classList.remove("active");
            menuToggle?.setAttribute("aria-expanded", "false");
        });
    });
});
