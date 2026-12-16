
/**
 * Private Chat - FAQ Manager
 * إدارة الأسئلة الشائعة.
 */

document.addEventListener("DOMContentLoaded", () => {
    const faqItems = document.querySelectorAll(".faq-item");

    if (faqItems.length === 0) return;

    faqItems.forEach(item => {
        item.addEventListener("toggle", () => {
            if (!item.open) return;

            faqItems.forEach(otherItem => {
                if (otherItem !== item && otherItem.open) {
                    otherItem.open = false;
                }
            });
        });
    });
});
