const fs = require("fs");
const http = require("http");
const https = require("https");
const crypto = require("crypto");

const {client_id, client_secret, scope, openqr_api_key} = require("./auth/credentials.json");

const port = 3000;
const all_sessions = [];
let cached_token = null;
let cached_location_id = null;
const server = http.createServer();

server.on("listening", listen_handler);
server.listen(port);
function listen_handler() {
    console.log(`Now Listening on Port ${port}`);
}

server.on("request", request_handler);
function request_handler(req, res) {
    console.log(`New Request from ${req.socket.remoteAddress} for ${req.url}`);
    if (req.url === "/") {
        const form = fs.createReadStream("html/index.html");
        res.writeHead(200, {"Content-Type": "text/html"});
        form.pipe(res);
    } 
    else if (req.url.startsWith("/create_payment_link")) {
        
        const user_input = new URL(req.url, `https://${req.headers.host}`).searchParams;
        const name = user_input.get("item_description");
        const amount = user_input.get("price");
        if (name == null || name === "" || amount == null || amount === "") {
            not_found(res);
            return;
        }
        if (cached_token) {
            console.log("Using cached token, skipping OAuth");
            send_payment_link_request({name, amount}, cached_token,cached_location_id, res);
            return;
        }
        const state = crypto.randomBytes(20).toString("hex");
        all_sessions.push({name, amount, state});
        redirect_to_square(state, res);
    } 
    else if (req.url.startsWith("/receive_code")) {
        const user_input = new URL(req.url, `https://${req.headers.host}`).searchParams;
        const code = user_input.get("code");
        const state = user_input.get("state");

        let session = all_sessions.find((session) => session.state === state);
        if (code === undefined || state === undefined || session === undefined) {
            not_found(res);
            return;
        }
        const {name, amount} = session;
        send_access_token_request(code, {name, amount}, res);
    } 
    else {
        not_found(res);
    }
}

function not_found(res) {
    res.writeHead(404, {"Content-Type": "text/html"});
    res.end(`<h1>404 Not Found</h1>`);
}

function redirect_to_square(state, res) {
    const authorization_endpoint = "https://connect.squareupsandbox.com/oauth2/authorize";
    let uri = new URLSearchParams({state, client_id, scope}).toString();
    console.log(uri);
    res.writeHead(302, {Location: `${authorization_endpoint}?${uri}`}).end();
}

function send_access_token_request(code, user_input, res) {
    const token_endpoint = "https://connect.squareupsandbox.com/oauth2/token";
    let post_data =JSON.stringify({client_id, client_secret, code, grant_type:"authorization_code"}).toString();
    let options = {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Square-Version": "2026-05-20"
        },
    };
    https.request(token_endpoint, options, 
        (token_stream) => process_stream(token_stream, receive_access_token, user_input, res)
    ).end(post_data);
}

function process_stream(stream, callback, ...args) {
    let body = "";
    stream.on("data", (chunk) => (body += chunk));
    stream.on("end", () => callback(body, ...args));
}

function receive_access_token(body, user_input, res){
    const {access_token} = JSON.parse(body);
    cached_token = access_token;
    get_location_id(user_input,access_token,res);
}

function get_location_id(user_input, access_token, res) {
    const endpoint = "https://connect.squareupsandbox.com/v2/locations";
    const options = {
        method: "GET",
        headers: {
            "Authorization": `Bearer ${access_token}`,
            "Square-Version": "2026-05-20"
        }
    };
    https.request(endpoint, options,
        (location_stream) => process_stream(location_stream, receive_location_id, user_input, access_token, res)
    ).end();
}

function receive_location_id(body, user_input, access_token, res) {
    const {locations} = JSON.parse(body);
    cached_location_id = locations[0].id;
    send_payment_link_request(user_input, access_token, cached_location_id, res);
}

function send_payment_link_request(user_input, access_token, location_id, res) {
    const {name, amount} = user_input;
    const endpoint = "https://connect.squareupsandbox.com/v2/online-checkout/payment-links";
    const post_data = JSON.stringify({
        idempotency_key: crypto.randomBytes(16).toString("hex"),
        quick_pay: {
            name: name,
            price_money: {
                amount: parseInt(amount) * 100,
                currency: "USD"
            },
            location_id: location_id
        }
    });
    const options = {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${access_token}`,
            "Square-Version": "2026-05-20"
        }
    };
    https.request(endpoint, options,
        (payment_stream) => process_stream(payment_stream, receive_payment_link, res)
    ).end(post_data);
}

function receive_payment_link(body, res) {
    const {payment_link} = JSON.parse(body);
    const {url} = payment_link;
    send_qr_request(url, res);
}

function send_qr_request(payment_url, res){
    const endpoint = "https://api.openqr.io/api/v1/qr-codes";
    const post_data = JSON.stringify({
        name:"Project Demo",
        type:"url",
        data:{
            "url":payment_url
        }
    })
    const options = {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Accept":"application/json",
            "Authorization": `Bearer ${openqr_api_key}`
        }
    };
    https.request(endpoint, options,
        (qr_stream) => process_stream(qr_stream, receive_qr_response, res)
    ).end(post_data);
}

function receive_qr_response(body, res) {
    console.log(body);
    const {data} = JSON.parse(body);
    const {image} = data;
    res.writeHead(200, {"Content-Type": "text/html"});
    res.end(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>Payment QR Code</title>
            <style>
                body {
                    margin: 40px auto;
                    max-width: 600px;
                    text-align: center;
                    font-family: sans-serif;
                }
                img { width: 300px; height: 300px; }
            </style>
        </head>
        <body>
            <h1>Your Payment QR Code</h1>
            <p>Scan to pay via Square</p>
            <img src="${image}" alt="QR Code" />
            <br />
            <a href="/">Generate Another</a>
        </body>
        </html>
    `);
}

