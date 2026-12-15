import { aiChat } from '../../libs/ai-provider.js';

export async function onRequest(context) {
  const { request, env } = context;

  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers, status: 204 });
  }

  try {
    let description = '';
    let template = '';

    if (request.method === 'GET') {
      const url = new URL(request.url);
      description = url.searchParams.get('description') || '';
      template = url.searchParams.get('template') || '';
    } else if (request.method === 'POST') {
      const body = await request.json();
      description = body.description || '';
      template = body.template || '';
    }

    if (!description || description.trim().length < 10) {
      return new Response(JSON.stringify({ error: 'Description must be at least 10 characters' }), { headers, status: 422 });
    }

    const systemPrompt = `You are an expert software architect. Generate a valid Mermaid.js diagram code from the user's description.
Return ONLY the Mermaid code block, nothing else.

CRITICAL SYNTAX RULES:
1. Node IDs MUST NOT contain spaces. Use short IDs with labels: APIGateway["API Gateway"] --> AuthService["Auth Service"]
2. Use proper Mermaid syntax (flowchart, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram, gantt, pie, journey)
3. For architecture diagrams, prefer 'flowchart TD' or 'flowchart LR' for system architecture
4. Use subgraphs for logical grouping (e.g., subgraph "Frontend", subgraph "Backend")
5. Include common architecture patterns: API Gateway, Load Balancer, Services, Databases, Cache, Message Queues, Auth
6. Style with classDef for visual hierarchy
7. Keep it clean and readable - max 30 nodes for clarity
8. NO spaces in node IDs - this causes parse errors
9. Use ID["Label"] syntax for all nodes with multi-word labels

Available templates context:
- microservices: API Gateway, Auth Service, User Service, Order Service, Payment Service, Notification Service, Databases, Cache, Message Queue
- monolith: Web App, Business Logic, Database, Background Jobs
- serverless: API Gateway, Lambda Functions, DynamoDB, S3, EventBridge, Cognito
- kubernetes: Ingress, Services, Deployments, ConfigMaps, Secrets, PersistentVolumes
- aws: CloudFront, ALB, ECS/Fargate, RDS, ElastiCache, SQS/SNS, Cognito, S3
- gcp: Cloud Load Balancing, Cloud Run, Cloud SQL, Memorystore, Pub/Sub, Cloud Storage, IAP
- azure: Front Door, App Service, Azure SQL, Redis Cache, Service Bus, Key Vault, Blob Storage
- event-driven: Event Producers, Event Bus, Event Consumers, Dead Letter Queue, Event Store
- c4-context: System Boundary, External Systems, Users, Containers
- c4-container: Containers, Databases, Message Buses, External APIs

User template: ${template || 'auto-detect from description'}`;

    const userPrompt = `Generate a Mermaid architecture diagram for: ${description}

IMPORTANT: Use ID["Label"] syntax for ALL nodes. Example: APIGateway["API Gateway"] --> AuthService["Auth Service"]. Never use bare words with spaces as node IDs.`;

    try {
      const result = await aiChat(env, {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.2,
        max_tokens: 2000
      });

      let mermaidCode = result.content.trim();

      // Extract the diagram out of the answer and decide whether it is usable.
      const checked = validateMermaidCode(mermaidCode);
      mermaidCode = checked.code;

      if (!checked.valid) {
        // Fallback: generate a basic architecture flowchart
        mermaidCode = generateFallbackDiagram(description, template);
      }

      // Optionally humanize the description using DeAI if available
      let humanizedDescription = description;
      if (env.DEVTOOLS_DEAI_KEY) {
        try {
          const deaiResponse = await fetch('https://deai.029101.xyz/humanize', {
            method: 'POST',
            headers: {
              'X-API-Key': env.DEVTOOLS_DEAI_KEY,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              text: `Architecture diagram generated for: ${description}`,
              mode: 'balanced',
              wait: true
            })
          });
          if (deaiResponse.ok) {
            const deaiData = await deaiResponse.json();
            humanizedDescription = deaiData.result || description;
          }
        } catch (e) {
          // DeAI failed, use original description
        }
      }

      return new Response(JSON.stringify({
        mermaidCode,
        originalDescription: description,
        humanizedDescription,
        template: template || 'auto-detected',
        modelUsed: result.model,
        provider: result.provider,
        generatedAt: new Date().toISOString()
      }), { headers });

    } catch (e) {
      console.error('AI generation error:', e);
      // Return fallback diagram on any error
      const fallback = generateFallbackDiagram(description, template);
      return new Response(JSON.stringify({
        mermaidCode: fallback,
        originalDescription: description,
        humanizedDescription: description,
        template: template || 'fallback',
        generatedAt: new Date().toISOString(),
        fallback: true,
        error: e.message
      }), { headers, status: 200 });
    }

  } catch (e) {
    console.error('Architecture diagram generation error:', e);
    // Return fallback diagram on any error
    const fallback = generateFallbackDiagram(description, template);
    return new Response(JSON.stringify({
      mermaidCode: fallback,
      originalDescription: description,
      humanizedDescription: description,
      template: template || 'fallback',
      generatedAt: new Date().toISOString(),
      fallback: true,
      error: e.message
    }), { headers, status: 200 });
  }
}

/**
 * Decide whether the model's answer is usable Mermaid, and return the bare diagram.
 *
 * Two failure classes are handled here, both measured against Mermaid.js v11:
 *
 *  - a markdown fence. Mermaid detects the diagram type from the first token, so a
 *    fenced body fails with "No diagram type detected matching given configuration
 *    for text: ```mermaid" (that message is truncated to five characters).
 *    Also handles incomplete/malformed fences like "```mer" (truncated "mermaid")
 *    which the AI sometimes returns, even when they appear in the MIDDLE of the
 *    response (e.g., "Here is your diagram:\n```mer\nflowchart TD...").
 *  - a node id containing a space (`API Gateway --> Auth Service`). Mermaid needs
 *    `AuthService["Auth Service"]`; the bare form is a parse error.
 *
 * The space check is token-level and stays on one line: a newline is a statement
 * break, so `GW` on one line and `Mobile` on the next are two ids, not one id with
 * a space. An explicit shape/label (`Auth["Auth Service"]`) is legal and is not
 * flagged.
 */
function validateMermaidCode(raw) {
  let code = String(raw == null ? '' : raw).trim();

  // First try complete fence: ```mermaid\n...\n``` or ```\n...\n```
  // Use lookahead (?=\s|$) to avoid matching incomplete "```mer" as "```" + "mer..."
  const codeBlockMatch = code.match(/```(?:mermaid)?(?=\s|$)\s*\n?([\s\S]*?)\n?```/);
  if (codeBlockMatch) {
    code = codeBlockMatch[1].trim();
  } else {
    // Fallback: strip any incomplete fence like "```mer" or "```" ANYWHERE in the
    // response. The AI may embed the fence mid-text (e.g., "Here's the diagram:\n```mer\n...").
    // Mermaid only cares about the first token, so remove anything that looks like
    // a fence opener before the actual diagram type keyword.
    code = code.replace(/```(?:mermaid|mer|md)?\s*\n?/gi, '');
    // Also strip trailing incomplete fence if present
    code = code.replace(/\n?```\s*$/i, '');
    code = code.trim();
  }

  const validStarts = ['flowchart', 'graph', 'sequenceDiagram', 'classDiagram', 'stateDiagram', 'erDiagram', 'gantt', 'pie', 'journey', 'timeline', 'gitgraph', 'mindmap', 'quadrantChart', 'requirementDiagram', 'sankey-beta', 'block-beta', 'packet-beta'];
  const isValidStart = validStarts.some(start => code.startsWith(start));

  const hasSpaceInNodeId =
    /[A-Za-z][A-Za-z0-9]*[ \t]+[A-Za-z][A-Za-z0-9]*[ \t]*(?:-->|---|-\.->|==>)/.test(code) ||
    /(?:-->|---|-\.->|==>)[ \t]*[A-Za-z][A-Za-z0-9]*[ \t]+[A-Za-z]/.test(code);

  return { code, valid: isValidStart && !hasSpaceInNodeId };
}

function generateFallbackDiagram(description, template) {
  const lower = description.toLowerCase();
  let code = 'flowchart TD\n';

  if (lower.includes('micro') || template === 'microservices') {
    code += '  subgraph Client["Client Applications"]\n    Web[Web App]\n    Mobile[Mobile App]\n  end\n\n';
    code += '  subgraph Gateway["API Gateway"]\n    GW[API Gateway / Load Balancer]\n  end\n\n';
    code += '  subgraph Services["Microservices"]\n    Auth[Auth Service]\n    User[User Service]\n    Order[Order Service]\n    Payment[Payment Service]\n    Notify[Notification Service]\n  end\n\n';
    code += '  subgraph Data["Data Layer"]\n    DB[(Primary Database)]\n    Cache[(Redis Cache)]\n    Queue[(Message Queue)]\n  end\n\n';
    code += '  Web --> GW\n  Mobile --> GW\n  GW --> Auth\n  GW --> User\n  GW --> Order\n  GW --> Payment\n  GW --> Notify\n  Auth --> DB\n  User --> DB\n  Order --> DB\n  Payment --> DB\n  Notify --> Queue\n  User --> Cache\n  Order --> Cache\n';
    code += '\n  classDef client fill:#e3f2fd,stroke:#1976d2,color:#0d47a1;\n  classDef gateway fill:#fff3e0,stroke:#f57c00,color:#e65100;\n  classDef service fill:#f3e5f5,stroke:#7b1fa2,color:#4a148c;\n  classDef data fill:#e8f5e9,stroke:#388e3c,color:#1b5e20;\n  class Web,Mobile client;\n  class GW gateway;\n  class Auth,User,Order,Payment,Notify service;\n  class DB,Cache,Queue data;';
  } else if (lower.includes('serverless') || template === 'serverless') {
    code += '  subgraph Client["Clients"]\n    Web[Web App]\n    Mobile[Mobile App]\n  end\n\n';
    code += '  subgraph Edge["Edge"]\n    CF[CloudFront / CDN]\n    APIGW[API Gateway]\n  end\n\n';
    code += '  subgraph Compute["Serverless Functions"]\n    AuthFn[Auth Lambda]\n    APIFn[API Lambda]\n    WorkerFn[Worker Lambda]\n  end\n\n';
    code += '  subgraph Data["Managed Services"]\n    DDB[(DynamoDB)]\n    S3[(S3 Storage)]\n    EB[EventBridge]\n    Cognito[Cognito Auth]\n  end\n\n';
    code += '  Web --> CF\n  Mobile --> CF\n  CF --> APIGW\n  APIGW --> AuthFn\n  APIGW --> APIFn\n  APIGW --> WorkerFn\n  AuthFn --> Cognito\n  APIFn --> DDB\n  WorkerFn --> S3\n  APIFn --> EB\n  WorkerFn --> EB\n';
    code += '\n  classDef client fill:#e3f2fd,stroke:#1976d2,color:#0d47a1;\n  classDef edge fill:#fff3e0,stroke:#f57c00,color:#e65100;\n  classDef compute fill:#f3e5f5,stroke:#7b1fa2,color:#4a148c;\n  classDef data fill:#e8f5e9,stroke:#388e3c,color:#1b5e20;\n  class Web,Mobile client;\n  class CF,APIGW edge;\n  class AuthFn,APIFn,WorkerFn compute;\n  class DDB,S3,EB,Cognito data;';
  } else if (lower.includes('kubernetes') || lower.includes('k8s') || template === 'kubernetes') {
    code += '  subgraph External["External"]\n    Users[Users]\n    DNS[DNS]\n  end\n\n';
    code += '  subgraph Cluster["Kubernetes Cluster"]\n    Ingress[Ingress Controller]\n    subgraph Namespace["namespace: production"]\n      SvcWeb[Service: web]\n      SvcAPI[Service: api]\n      DepWeb[Deployment: web]\n      DepAPI[Deployment: api]\n      CM[ConfigMap]\n      Secret[Secrets]\n      PVC[PersistentVolumeClaim]\n    end\n  end\n\n';
    code += '  subgraph ExternalSvcs["External Services"]\n    DB[(Cloud SQL)]\n    Cache[(Redis)]\n    MQ[Message Queue]\n  end\n\n';
    code += '  Users --> DNS\n  DNS --> Ingress\n  Ingress --> SvcWeb\n  Ingress --> SvcAPI\n  SvcWeb --> DepWeb\n  SvcAPI --> DepAPI\n  DepWeb --> CM\n  DepWeb --> Secret\n  DepAPI --> CM\n  DepAPI --> Secret\n  DepAPI --> PVC\n  DepAPI --> DB\n  DepAPI --> Cache\n  DepAPI --> MQ\n';
    code += '\n  classDef ext fill:#f5f5f5,stroke:#757575,color:#424242;\n  classDef ingress fill:#fff3e0,stroke:#f57c00,color:#e65100;\n  classDef k8s fill:#e8f5e9,stroke:#388e3c,color:#1b5e20;\n  classDef svc fill:#e3f2fd,stroke:#1976d2,color:#0d47a1;\n  classDef ext2 fill:#fce4ec,stroke:#c2185b,color:#880e4f;\n  class Users,DNS ext;\n  class Ingress ingress;\n  class SvcWeb,SvcAPI,DepWeb,DepAPI,CM,Secret,PVC k8s;\n  class DB,Cache,MQ ext2;';
  } else if (lower.includes('aws') || template === 'aws') {
    code += '  subgraph Users["Users"]\n    Client[Client Apps]\n  end\n\n';
    code += '  subgraph Edge["Edge Network"]\n    CF[CloudFront]\n    WAF[WAF]\n    Route53[Route 53]\n  end\n\n';
    code += '  subgraph Network["VPC"]\n    ALB[Application Load Balancer]\n    subgraph Public["Public Subnets"]\n      NAT[NAT Gateway]\n    end\n    subgraph Private["Private Subnets"]\n      ECS[ECS Fargate Services]\n      RDS[(RDS PostgreSQL)]\n      ElastiCache[(ElastiCache Redis)]\n    end\n    subgraph Data["Data Services"]\n      S3[S3 Buckets]\n      SQS[SQS Queues]\n      SNS[SNS Topics]\n    end\n  end\n\n';
    code += '  subgraph Auth["Identity"]\n    Cognito[Cognito User Pools]\n    IAM[IAM Roles]\n  end\n\n';
    code += '  Client --> Route53\n  Route53 --> CF\n  CF --> WAF\n  WAF --> ALB\n  ALB --> ECS\n  ECS --> RDS\n  ECS --> ElastiCache\n  ECS --> S3\n  ECS --> SQS\n  ECS --> SNS\n  ECS --> Cognito\n  ECS --> IAM\n';
    code += '\n  classDef user fill:#e3f2fd,stroke:#1976d2,color:#0d47a1;\n  classDef edge fill:#fff3e0,stroke:#f57c00,color:#e65100;\n  classDef net fill:#f3e5f5,stroke:#7b1fa2,color:#4a148c;\n  classDef svc fill:#e8f5e9,stroke:#388e3c,color:#1b5e20;\n  classDef data fill:#fce4ec,stroke:#c2185b,color:#880e4f;\n  classDef auth fill:#ede7f6,stroke:#5e35b1,color:#311b92;\n  class Client user;\n  class CF,WAF,Route53 edge;\n  class ALB,NAT,ECS net;\n  class RDS,ElastiCache svc;\n  class S3,SQS,SNS data;\n  class Cognito,IAM auth;';
  } else if (lower.includes('gcp') || lower.includes('google cloud') || template === 'gcp') {
    code += '  subgraph Users["Users"]\n    Client[Client Apps]\n  end\n\n';
    code += '  subgraph Edge["Edge"]\n    CLB[Cloud Load Balancing]\n    CDN[Cloud CDN]\n    Armor[Cloud Armor]\n  end\n\n';
    code += '  subgraph Compute["Serverless Compute"]\n    CR[Cloud Run Services]\n    CFn[Cloud Functions]\n  end\n\n';
    code += '  subgraph Data["Managed Data"]\n    CSQL[(Cloud SQL)]\n    FS[(Firestore)]\n    Mem[(Memorystore Redis)]\n    PubSub[Pub/Sub]\n    GCS[Cloud Storage]\n  end\n\n';
    code += '  subgraph Auth["Identity"]\n    IAP[Identity-Aware Proxy]\n    IAM[Cloud IAM]\n  end\n\n';
    code += '  Client --> CLB\n  CLB --> CDN\n  CDN --> Armor\n  Armor --> CR\n  Armor --> CFn\n  CR --> CSQL\n  CR --> FS\n  CR --> Mem\n  CR --> PubSub\n  CR --> GCS\n  CFn --> PubSub\n  CFn --> GCS\n  CR --> IAP\n  CR --> IAM\n';
    code += '\n  classDef user fill:#e3f2fd,stroke:#1976d2,color:#0d47a1;\n  classDef edge fill:#fff3e0,stroke:#f57c00,color:#e65100;\n  classDef comp fill:#f3e5f5,stroke:#7b1fa2,color:#4a148c;\n  classDef data fill:#e8f5e9,stroke:#388e3c,color:#1b5e20;\n  classDef auth fill:#ede7f6,stroke:#5e35b1,color:#311b92;\n  class Client user;\n  class CLB,CDN,Armor edge;\n  class CR,CFn comp;\n  class CSQL,FS,Mem,PubSub,GCS data;\n  class IAP,IAM auth;';
  } else if (lower.includes('azure') || template === 'azure') {
    code += '  subgraph Users["Users"]\n    Client[Client Apps]\n  end\n\n';
    code += '  subgraph Edge["Edge Network"]\n    FD[Front Door]\n    WAF[WAF]\n    DNS[Azure DNS]\n  end\n\n';
    code += '  subgraph Compute["App Services"]\n    AS[App Service Plan]\n    WebApp[Web App]\n    FuncApp[Function App]\n  end\n\n';
    code += '  subgraph Data["Data Services"]\n    SQL[(Azure SQL)]\n    Cache[(Azure Cache for Redis)]\n    SB[Service Bus]\n    Blob[Blob Storage]\n    KV[Key Vault]\n  end\n\n';
    code += '  subgraph Auth["Identity"]\n    AAD[Azure AD / Entra ID]\n    MSI[Managed Identity]\n  end\n\n';
    code += '  Client --> DNS\n  DNS --> FD\n  FD --> WAF\n  WAF --> WebApp\n  WebApp --> SQL\n  WebApp --> Cache\n  WebApp --> SB\n  WebApp --> Blob\n  WebApp --> KV\n  FuncApp --> SB\n  FuncApp --> Blob\n  WebApp --> AAD\n  WebApp --> MSI\n';
    code += '\n  classDef user fill:#e3f2fd,stroke:#1976d2,color:#0d47a1;\n  classDef edge fill:#fff3e0,stroke:#f57c00,color:#e65100;\n  classDef comp fill:#f3e5f5,stroke:#7b1fa2,color:#4a148c;\n  classDef data fill:#e8f5e9,stroke:#388e3c,color:#1b5e20;\n  classDef auth fill:#ede7f6,stroke:#5e35b1,color:#311b92;\n  class Client user;\n  class FD,WAF,DNS edge;\n  class AS,WebApp,FuncApp comp;\n  class SQL,Cache,SB,Blob data;\n  class KV,AAD,MSI auth;';
  } else if (lower.includes('event') || lower.includes('event-driven') || template === 'event-driven') {
    code += '  subgraph Producers["Event Producers"]\n    Web[Web App]\n    Mobile[Mobile App]\n    IoT[IoT Devices]\n    Scheduler[Scheduler]\n  end\n\n';
    code += '  subgraph EventBus["Event Bus"]\n    Kafka[Kafka / EventBridge]\n    DLQ[Dead Letter Queue]\n  end\n\n';
    code += '  subgraph Consumers["Event Consumers"]\n    OrderProc[Order Processor]\n    PaymentProc[Payment Processor]\n    InventoryProc[Inventory Processor]\n    NotificationProc[Notification Processor]\n    AnalyticsProc[Analytics Processor]\n  end\n\n';
    code += '  subgraph Stores["Event Stores"]\n    ES[Event Store]\n    ReadModel[Read Models]\n    Warehouse[Data Warehouse]\n  end\n\n';
    code += '  Web --> Kafka\n  Mobile --> Kafka\n  IoT --> Kafka\n  Scheduler --> Kafka\n  Kafka --> DLQ\n  Kafka --> OrderProc\n  Kafka --> PaymentProc\n  Kafka --> InventoryProc\n  Kafka --> NotificationProc\n  Kafka --> AnalyticsProc\n  OrderProc --> ES\n  PaymentProc --> ES\n  InventoryProc --> ES\n  NotificationProc --> ES\n  AnalyticsProc --> ES\n  ES --> ReadModel\n  ES --> Warehouse\n';
    code += '\n  classDef prod fill:#e3f2fd,stroke:#1976d2,color:#0d47a1;\n  classDef bus fill:#fff3e0,stroke:#f57c00,color:#e65100;\n  classDef cons fill:#f3e5f5,stroke:#7b1fa2,color:#4a148c;\n  classDef store fill:#e8f5e9,stroke:#388e3c,color:#1b5e20;\n  class Web,Mobile,IoT,Scheduler prod;\n  class Kafka,DLQ bus;\n  class OrderProc,PaymentProc,InventoryProc,NotificationProc,AnalyticsProc cons;\n  class ES,ReadModel,Warehouse store;';
  } else if (lower.includes('c4') || lower.includes('context') || template === 'c4-context') {
    // C4 needs its own diagram keyword: Mermaid.js detects the type from the first
    // token, and 'flowchart TD' + C4 body is not a diagram at all
    // ("No diagram type detected matching given configuration for text: title ...").
    code = 'C4Context\n';
    code += '  title System Context Diagram\n\n';
    code += '  Person(User, "User", "A user of the system")\n  Person(Admin, "Admin", "System administrator")\n  System_Boundary(b1, "E-Commerce System") {\n    System(WebApp, "Web Application", "Customer-facing web app")\n    System(MobileApp, "Mobile App", "iOS and Android apps")\n    System(API, "Backend API", "REST/GraphQL API")\n  }\n  System_Ext(Payment, "Payment Gateway", "External payment processor")\n  System_Ext(Email, "Email Service", "Transactional email provider")\n  System_Ext(Analytics, "Analytics", "Third-party analytics")\n\n  Rel(User, WebApp, "Uses", "HTTPS")\n  Rel(Admin, API, "Manages", "HTTPS")\n  Rel(WebApp, API, "Calls", "JSON/HTTPS")\n  Rel(MobileApp, API, "Calls", "JSON/HTTPS")\n  Rel(API, Payment, "Processes payments", "HTTPS")\n  Rel(API, Email, "Sends emails", "HTTPS")\n  Rel(API, Analytics, "Tracks events", "HTTPS")\n\n  UpdateLayoutConfig($c4ShapeInRow="3", $c4BoundaryInRow="1")';
  } else if (lower.includes('container') || template === 'c4-container') {
    code = 'C4Container\n';
    code += '  title Container Diagram\n\n';
    code += '  Person(User, "User", "A user of the system")\n  System_Boundary(sys, "E-Commerce System") {\n    Container(WebApp, "Web App", "React, TypeScript", "Delivers UI")\n    Container(MobileApp, "Mobile App", "React Native", "Delivers mobile UI")\n    Container(API, "API Gateway", "Node.js, Express", "Routes requests")\n    Container(AuthSvc, "Auth Service", "Go, gRPC", "Authentication")\n    Container(UserSvc, "User Service", "Java, Spring", "User management")\n    Container(OrderSvc, "Order Service", "Python, FastAPI", "Order processing")\n    ContainerDb(DB, "Database", "PostgreSQL", "Stores data")\n    ContainerDb(Cache, "Cache", "Redis", "Caches sessions")\n    ContainerQueue(MQ, "Message Queue", "Kafka", "Async messaging")\n  }\n  System_Ext(Payment, "Payment Gateway", "Stripe", "Payments")\n  System_Ext(Email, "Email Service", "SendGrid", "Emails")\n\n  Rel(User, WebApp, "Uses", "HTTPS")\n  Rel(User, MobileApp, "Uses", "HTTPS")\n  Rel(WebApp, API, "Calls", "JSON/HTTPS")\n  Rel(MobileApp, API, "Calls", "JSON/HTTPS")\n  Rel(API, AuthSvc, "Authenticates", "gRPC")\n  Rel(API, UserSvc, "User ops", "gRPC")\n  Rel(API, OrderSvc, "Order ops", "gRPC")\n  Rel(AuthSvc, DB, "Reads/Writes", "SQL")\n  Rel(UserSvc, DB, "Reads/Writes", "SQL")\n  Rel(OrderSvc, DB, "Reads/Writes", "SQL")\n  Rel(AuthSvc, Cache, "Caches tokens", "Redis")\n  Rel(OrderSvc, MQ, "Publishes events", "Kafka")\n  Rel(UserSvc, Payment, "Charges", "HTTPS")\n  Rel(OrderSvc, Email, "Sends confirmations", "HTTPS")\n\n  UpdateLayoutConfig($c4ShapeInRow="4", $c4BoundaryInRow="1")';
  } else {
    // Generic architecture
    code += '  subgraph Frontend["Frontend"]\n    Web[Web Application]\n    Mobile[Mobile App]\n  end\n\n';
    code += '  subgraph Backend["Backend Services"]\n    GW[API Gateway]\n    Auth[Auth Service]\n    API[Business Logic API]\n    Worker[Background Workers]\n  end\n\n';
    code += '  subgraph Data["Data Layer"]\n    DB[(Primary Database)]\n    Cache[(Cache)]\n    Queue[(Message Queue)]\n    Storage[Object Storage]\n  end\n\n';
    code += '  Web --> GW\n  Mobile --> GW\n  GW --> Auth\n  GW --> API\n  GW --> Worker\n  Auth --> DB\n  Auth --> Cache\n  API --> DB\n  API --> Cache\n  API --> Queue\n  Worker --> DB\n  Worker --> Queue\n  API --> Storage\n  Worker --> Storage\n';
    code += '\n  classDef fe fill:#e3f2fd,stroke:#1976d2,color:#0d47a1;\n  classDef be fill:#f3e5f5,stroke:#7b1fa2,color:#4a148c;\n  classDef data fill:#e8f5e9,stroke:#388e3c,color:#1b5e20;\n  class Web,Mobile fe;\n  class GW,Auth,API,Worker be;\n  class DB,Cache,Queue,Storage data;';
  }

  return code;
}