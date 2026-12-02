const status = document.querySelector("#status");

const checkServer = async () => {
  try {
    const response = await fetch("/api/health");
    if (!response.ok) {
      throw new Error(`Status ${response.status}`);
    }
    status.textContent = "Server is running.";
  } catch {
    status.textContent = "Server is not responding.";
  }
};

checkServer();
