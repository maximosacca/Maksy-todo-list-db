const auth = firebase.auth();
const provider = new firebase.auth.GoogleAuthProvider();

auth.languageCode = "es";

export async function login() {
    try {
        const response = await auth.signInWithPopup(provider);
        return response.user;
    } catch (error) {
        console.error("Error al iniciar sesión", error);
        throw error;
    }
}

export function logout() {
    return auth.signOut();
}
